import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  SEB_CONFIG_KEY_HEADER,
  SEB_LAUNCH_PARAM,
  SEB_REQUEST_HASH_HEADER,
  sebConfigKey,
  sebConfigOptionsFor,
  sebLaunchUrl,
  sebProblemConfigOptions,
  sebUrlCandidates,
  verifySeb,
  type SebRefusal,
} from "@recx/shared";
import { audit } from "@/lib/audit";
import { loginPathFor } from "@/lib/auth/return-path";
import { currentSessionId, getCurrentUser, setSessionCookie } from "@/lib/auth/session";
import { hashSessionToken } from "@/lib/auth/session-token";
import type { SignInFailure } from "@/lib/auth/sign-in-errors";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { UnauthorizedError } from "@/lib/errors";
import { pageRequest } from "@/lib/exam/containment";
import { EXAM_BROWSER_SESSION_SLACK_MS } from "@/lib/exam/exam-browser";
import { requestUrlCandidates } from "@/lib/exam/request-url";
import { SEB_CONFIG_TOKEN_PARAM, problemSebConfigToken, sebConfigToken } from "@/lib/exam/seb-config-link";
import { seeOther } from "@/lib/http/form-body";
import { requestIpHash } from "@/lib/ip";

/**
 * Automatic sign-in for Safe Exam Browser (December 2026).
 *
 * SEB opens with an empty cookie jar and loads nothing but this site, so a
 * student inside it met a sign-in form, and Google's page could not open at
 * all. Now "Open in Safe Exam Browser" is pressed by a signed-in student in
 * their usual browser, and carries that sign-in across:
 *
 *   1. The press mints a code (`sebLaunchFor`). Only its sha256 is stored,
 *      with whom it is for, the one paper or problem it opens, and the session
 *      it was pressed in.
 *   2. The `sebs://` link carries it. SEB adds it to the start URL of the
 *      settings file, which is a route here (`sebStart`).
 *   3. The route checks SEB's Config Key, spends the code and gives the window
 *      a session of its own.
 *
 * What bounds a code: five minutes, one use, one paper or problem, cancelled
 * by signing out, and refused without the Config Key of the settings file this
 * site serves for that paper or problem. The last one is what stops a link
 * pasted into an ordinary browser. It is worth what the Config Key is worth
 * everywhere else: the file is not secret, so somebody who writes their own
 * client can compute the header (docs/PROCTORING.md). All they gain is a
 * session on the account they were signed in to when they pressed the button.
 *
 * The session is never renewed, lasts the paper plus the slack a REC Exam
 * Browser window gets, and is deleted when the paper is handed in
 * (`endSafeExamBrowserSessions` in packages/db).
 */

export const SEB_LAUNCH_TTL_MS = 5 * 60_000;

/** What the window's session is called on the student's devices screen. */
export const SEB_SESSION_AGENT = "Safe Exam Browser";

/** 32 random bytes, base64url. */
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type SebTarget = "assessment" | "problem";

const TARGETS = {
  assessment: {
    options: sebConfigOptionsFor,
    page: (slug: string) => `/assessments/${slug}/readiness`,
    config: (slug: string) => `/api/exam/seb-config/${slug}`,
    configToken: sebConfigToken,
    entityType: "Assessment",
  },
  problem: {
    options: sebProblemConfigOptions,
    page: (slug: string) => `/problems/${slug}`,
    config: (slug: string) => `/api/problems/seb-config/${slug}`,
    configToken: problemSebConfigToken,
    entityType: "Problem",
  },
} as const;

/**
 * Mint a code for the signed-in student and return the link that opens SEB.
 * The caller has already decided they may open the paper or problem.
 */
export async function sebLaunchFor(args: {
  readonly target: SebTarget;
  readonly slug: string;
  readonly id: string;
  readonly userId: string;
}): Promise<{ readonly launchUrl: string; readonly expiresAt: Date }> {
  const mintedInSessionId = await currentSessionId();
  if (!mintedInSessionId) throw new UnauthorizedError();

  const code = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = new Date(now + SEB_LAUNCH_TTL_MS);
  // Codes this student never used are worth nothing once they expire.
  await db.sebLaunch.deleteMany({ where: { userId: args.userId, spentAt: null, expiresAt: { lt: new Date(now) } } });
  await db.sebLaunch.create({
    data: {
      userId: args.userId,
      assessmentId: args.target === "assessment" ? args.id : null,
      problemId: args.target === "problem" ? args.id : null,
      codeHash: sha256(code),
      mintedInSessionId,
      ipHashMinted: await requestIpHash(),
      expiresAt,
    },
  });

  const target = TARGETS[args.target];
  await audit({
    actorId: args.userId,
    action: "exam.seb.launch_minted",
    entityType: target.entityType,
    entityId: args.id,
    sensitivity: "SECURITY",
  });

  // The host the student reached us on: the file and its Config Key name it.
  const { origin } = new URL((await pageRequest(target.page(args.slug))).url);
  const config = `${origin}${target.config(args.slug)}?${SEB_CONFIG_TOKEN_PARAM}=${encodeURIComponent(target.configToken(args.slug))}`;
  return { launchUrl: sebLaunchUrl(config, code), expiresAt };
}

/**
 * Is this request from SEB running the settings file this site serves for the
 * paper or problem? Only that file's key counts here, not one an administrator
 * saved: a code only ever travels with our file.
 */
export function sebFileVerdict(request: Request, target: SebTarget, slug: string): "ok" | SebRefusal {
  const candidates = requestUrlCandidates(request, env().APP_URL);
  const presented = {
    configKeyHash: request.headers.get(SEB_CONFIG_KEY_HEADER),
    requestHash: request.headers.get(SEB_REQUEST_HASH_HEADER),
  };
  let refusal: SebRefusal = "absent";
  for (const candidate of candidates) {
    const configKey = sebConfigKey(TARGETS[target].options(new URL(candidate).origin, slug), sha256);
    for (const absoluteUrl of sebUrlCandidates(candidate)) {
      const verdict = verifySeb({ absoluteUrl, keys: { configKey, browserExamKey: null }, presented, sha256 });
      if (verdict.ok) return "ok";
      if (verdict.refusal === "mismatch") refusal = "mismatch";
    }
  }
  return refusal;
}

type Redeemed =
  | { readonly ok: true; readonly token: string; readonly expiresAt: Date }
  | { readonly ok: false; readonly reason: "seb-expired" | "seb-only" | "seb-settings" };

async function redeem(request: Request, target: SebTarget, slug: string, code: string): Promise<Redeemed> {
  if (!CODE_PATTERN.test(code)) return { ok: false, reason: "seb-expired" };
  const row = await db.sebLaunch.findUnique({
    where: { codeHash: sha256(code) },
    include: {
      assessment: { select: { slug: true, durationSec: true } },
      problem: { select: { slug: true } },
    },
  });
  const now = new Date();
  const intended = target === "assessment" ? row?.assessment?.slug : row?.problem?.slug;
  if (!row || intended !== slug || row.expiresAt <= now) return { ok: false, reason: "seb-expired" };

  const about = {
    actorId: null,
    entityType: TARGETS[target].entityType,
    entityId: row.assessmentId ?? row.problemId,
    targetUserId: row.userId,
    sensitivity: "SECURITY",
  } as const;
  const ipHash = await requestIpHash();

  // Before the code is spent, so a link opened in the wrong browser first
  // still works in the right one.
  const verdict = sebFileVerdict(request, target, slug);
  if (verdict !== "ok") {
    await audit({ ...about, action: "exam.seb.launch_refused", metadata: { refusal: verdict }, ipHash });
    return { ok: false, reason: verdict === "absent" ? "seb-only" : "seb-settings" };
  }
  if (row.spentAt !== null) {
    await audit({ ...about, action: "exam.seb.launch_reused", ipHash });
    return { ok: false, reason: "seb-expired" };
  }
  const minter = await db.session.findUnique({ where: { id: row.mintedInSessionId }, select: { userId: true } });
  if (minter?.userId !== row.userId) return { ok: false, reason: "seb-expired" };

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + (row.assessment?.durationSec ?? 0) * 1000 + EXAM_BROWSER_SESSION_SLACK_MS);
  const spent = await db.$transaction(async (tx) => {
    // The filter is what makes it single use: of two requests, one updates a row.
    const claimed = await tx.sebLaunch.updateMany({ where: { id: row.id, spentAt: null }, data: { spentAt: now } });
    if (claimed.count !== 1) return false;
    // A window opened earlier for the same paper or problem has been replaced.
    await tx.session.deleteMany({
      where: { sebLaunch: { is: { userId: row.userId, assessmentId: row.assessmentId, problemId: row.problemId } } },
    });
    const session = await tx.session.create({
      data: {
        tokenHash: hashSessionToken(token),
        userId: row.userId,
        expiresAt,
        userAgent: SEB_SESSION_AGENT,
        ipHash,
        renewable: false,
        signedInBy: "EXAM_BROWSER",
      },
      select: { id: true },
    });
    await tx.sebLaunch.update({ where: { id: row.id }, data: { sessionId: session.id } });
    return true;
  });
  if (!spent) return { ok: false, reason: "seb-expired" };

  await audit({
    ...about,
    action: "exam.seb.launch_used",
    // A code used from another address than it was pressed at may have been
    // passed on. Recorded, not refused: a campus proxy does it too.
    metadata: { sameAddress: row.ipHashMinted === null || ipHash === null ? null : row.ipHashMinted === ipHash },
    ipHash,
  });
  return { ok: true, token, expiresAt };
}

/**
 * The start URL of the settings file. With a good code: sign the window in and
 * go on to the page. With none (the file was opened by hand), or in a window
 * already signed in (SEB reloading its start URL): just go on to the page.
 */
export async function sebStart(request: Request, target: SebTarget, slug: string): Promise<Response> {
  // The slug goes into a Location header.
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return Response.json({ error: "Not found." }, { status: 404 });
  const page = TARGETS[target].page(slug);
  const code = new URL(request.url).searchParams.get(SEB_LAUNCH_PARAM);
  if (code === null) return seeOther(page);

  const result = await redeem(request, target, slug, code);
  if (result.ok) {
    await setSessionCookie(result.token, result.expiresAt);
    return seeOther(page);
  }
  if (await getCurrentUser()) return seeOther(page);
  const login = loginPathFor(page);
  const failure: SignInFailure = result.reason;
  return seeOther(`${login}${login.includes("?") ? "&" : "?"}error=${failure}`);
}
