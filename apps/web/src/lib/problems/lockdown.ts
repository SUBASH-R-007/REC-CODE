import "server-only";
import { createHash } from "node:crypto";
import {
  SEB_CONFIG_KEY_HEADER,
  SEB_REQUEST_HASH_HEADER,
  sebConfigKey,
  sebProblemConfigOptions,
  sebUrlCandidates,
  verifySeb,
  type SebKeys,
  type SebVerdict,
} from "@recx/shared";
import type { ProblemVisibility } from "@recx/db";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { examBrowserVersionFloor, sebKeysFor } from "@/lib/exam/containment";
import { noteExamBrowserSeen, problemSittingClaimedBy, verifyExamBrowserRequest } from "@/lib/exam/exam-browser";
import { requestUrlCandidates } from "@/lib/exam/request-url";

/**
 * How a student must open one practice problem (December 2026).
 *
 * An admin sets `Problem.lockdown` per problem; it is NONE unless they do.
 * Read here, uncached, by the three places that matter: the problem page,
 * Run and Submit. Assessments never read it -- a paper has its own proctor
 * mode -- and a contest reaches a problem through the same page and the same
 * two actions, so a locked problem is locked in a contest too.
 *
 *   RESTRICTED  The page asks for full screen and blocks copy, cut, paste,
 *               drop and the context menu. That is enforced by the page
 *               alone; nothing a server receives can prove a window was full
 *               screen, so the server lets it through and says so.
 *   SEB         Safe Exam Browser, verified on every request exactly as a
 *               paper is: the Config Key of the file this deployment serves
 *               for the problem (or the college-wide key a super-admin
 *               saved), and the request hash over the URL.
 *   RECX        REC Exam Browser: a sitting launched for this problem, bound
 *               and not ended, whose key signed this request.
 *
 * A page render cannot rebuild the URL the browser signed when the App
 * Router re-fetches it as `?_rsc=…` (lib/exam/request-url.ts), so a page
 * render accepts `mismatch` -- headers that WERE sent -- on the terms the
 * paper's page uses: for REC Exam Browser, only from the session issued to
 * that sitting's window. Run and Submit have the real URL and are verified
 * exactly, which is what keeps code from being judged outside the browser.
 */

export const PROBLEM_LOCKDOWNS = ["NONE", "RESTRICTED", "SEB", "RECX"] as const;
export type ProblemLockdown = (typeof PROBLEM_LOCKDOWNS)[number];

export type LockdownRefusal = "seb_required" | "recx_required";

export type LockdownVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly refusal: LockdownRefusal; readonly detail: string; readonly message: string };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export const LOCKDOWN_MESSAGES: Readonly<Record<LockdownRefusal, string>> = Object.freeze({
  seb_required: "This problem can only be solved in Safe Exam Browser. Open it from the problem page.",
  recx_required: "This problem can only be solved in REC Exam Browser. Open it from the problem page.",
});

/**
 * The problem's id, lockdown and visibility, read fresh: a change applies on
 * the next request. Visibility rides along because the same three places
 * check it (lib/problems/visibility.ts).
 */
export async function problemLockdownBySlug(slug: string): Promise<{
  readonly id: string;
  readonly lockdown: ProblemLockdown;
  readonly visibility: ProblemVisibility;
} | null> {
  return db.problem.findUnique({ where: { slug }, select: { id: true, lockdown: true, visibility: true } });
}

/** `APP_URL`, or null where the environment is not loaded (unit tests). */
function appUrl(): string | null {
  try {
    return env().APP_URL;
  } catch {
    return null;
  }
}

/**
 * The key pairs a request for this problem may carry: the college-wide pair
 * a super-admin saved, if any, and the Config Key of the file this
 * deployment serves for the problem, once per origin the request could have
 * been made on. Both, not one or the other: a college that hands out its own
 * .seb file still gets the problem's file to work.
 */
async function problemSebKeySets(request: Request, slug: string): Promise<SebKeys[]> {
  const sets: SebKeys[] = [];
  const saved = await sebKeysFor(null);
  if (saved.configKey || saved.browserExamKey) sets.push(saved);
  const origins = new Set<string>();
  for (const candidate of requestUrlCandidates(request, appUrl())) {
    try {
      origins.add(new URL(candidate).origin);
    } catch {
      // Not a URL, so not an origin a file was written for.
    }
  }
  for (const origin of origins) {
    sets.push({ configKey: sebConfigKey(sebProblemConfigOptions(origin, slug), sha256), browserExamKey: null });
  }
  return sets;
}

async function verifyProblemSeb(request: Request, slug: string): Promise<SebVerdict> {
  const presented = {
    configKeyHash: request.headers.get(SEB_CONFIG_KEY_HEADER),
    requestHash: request.headers.get(SEB_REQUEST_HASH_HEADER),
  };
  const urls = [...new Set(requestUrlCandidates(request, appUrl()).flatMap(sebUrlCandidates))];
  let refused: SebVerdict | null = null;
  for (const keys of await problemSebKeySets(request, slug)) {
    for (const absoluteUrl of urls) {
      const verdict = verifySeb({ absoluteUrl, keys, presented, sha256 });
      if (verdict.ok) return verdict;
      if (refused === null || verdict.refusal === "mismatch") refused = verdict;
    }
  }
  return refused ?? { ok: false, refusal: "absent", message: LOCKDOWN_MESSAGES.seb_required };
}

/**
 * May this request work on this problem? `pageRender` is set only by the
 * problem page, with the signed-in session that is rendering it.
 */
export async function checkProblemLockdown(args: {
  readonly request: Request;
  readonly userId: string;
  readonly problem: { readonly id: string; readonly slug: string; readonly lockdown: ProblemLockdown };
  readonly pageRender?: { readonly sessionId: string | null };
}): Promise<LockdownVerdict> {
  const { lockdown } = args.problem;
  // Only the two browsers are the server's to check; anything else -- NONE,
  // RESTRICTED, or a value this build does not know -- is not locked here.
  if (lockdown !== "SEB" && lockdown !== "RECX") return { ok: true };

  if (lockdown === "SEB") {
    const verdict = await verifyProblemSeb(args.request, args.problem.slug);
    if (verdict.ok) return { ok: true };
    if (args.pageRender && verdict.refusal === "mismatch") return { ok: true };
    return { ok: false, refusal: "seb_required", detail: verdict.refusal, message: LOCKDOWN_MESSAGES.seb_required };
  }

  // RECX
  const sitting = await problemSittingClaimedBy({
    request: args.request,
    userId: args.userId,
    problemId: args.problem.id,
  });
  if (!sitting) {
    return { ok: false, refusal: "recx_required", detail: "absent", message: LOCKDOWN_MESSAGES.recx_required };
  }
  const verdict = await verifyExamBrowserRequest({
    request: args.request,
    absoluteUrl: requestUrlCandidates(args.request, appUrl()),
    expectedSittingId: sitting.id,
    versionFloor: await examBrowserVersionFloor(),
  });
  if (verdict.ok) {
    if (!args.pageRender) await noteExamBrowserSeen(verdict.sittingId, verdict.version);
    return { ok: true };
  }
  const vouched =
    args.pageRender !== undefined &&
    verdict.refusal === "mismatch" &&
    args.pageRender.sessionId !== null &&
    sitting.sessionId !== null &&
    args.pageRender.sessionId === sitting.sessionId;
  if (vouched) return { ok: true };
  return { ok: false, refusal: "recx_required", detail: verdict.refusal, message: verdict.message };
}
