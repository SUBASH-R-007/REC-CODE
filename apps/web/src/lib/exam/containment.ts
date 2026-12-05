import "server-only";
import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import {
  SEB_CONFIG_KEY_HEADER,
  SEB_REFUSAL_MESSAGES,
  SEB_REQUEST_HASH_HEADER,
  matchesAnyCidr,
  sebConfigKey,
  sebConfigOptionsFor,
  sebUrlCandidates,
  verifySeb,
  type ProctorMode,
  type SebKeys,
  type SebVerdict,
} from "@recx/shared";
import { audit } from "@/lib/audit";
import { SESSION_COOKIE, hashSessionToken } from "@/lib/auth/session-token";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { noteExamBrowserSeen, verifyExamBrowserRequest } from "@/lib/exam/exam-browser";
import { EXAM_BROWSER_SETTING_KEY, versionFloorOf } from "@/lib/exam/exam-browser-setting";
import { requestIp } from "@/lib/ip";
import { forwardedMethod, forwardedPath, requestUrlCandidates } from "@/lib/exam/request-url";

/**
 * Hall containment (Phase 6d): the network allowlist and Safe Exam Browser.
 *
 * SPEC §5 on what these are worth, which is the honest framing the product
 * uses everywhere:
 *
 *   IP/CIDR allowlisting is defeated by a VPN or hotspot outside a lab;
 *   inside a lab it usefully detects a candidate who has left the supervised
 *   network.
 *
 *   Server-side key verification is the part most deployments skip and the
 *   part that matters.
 *
 * So neither claims to stop anything. Together with a physical invigilator
 * they raise the cost of sitting an exam from somewhere you should not be,
 * and that is all they are sold as (docs/PROCTORING.md).
 *
 * The allowlist is re-checked on EVERY heartbeat, not only at start, "so
 * leaving the lab network ends the session". The one asymmetry worth knowing:
 * a candidate who starts inside the hall and then leaves it is stopped, and a
 * candidate who was never in it never starts.
 *
 * In EVERY proctor mode, not only LAB_SUPERVISED (December 2026). A hall can
 * be scheduled for a kiosk paper too, and its form has always said "leave
 * blank to accept any network" -- but the check only ran for a lab paper, so
 * the networks an admin typed into a Safe Exam Browser or REC Exam Browser
 * hall were stored and never read, and a candidate with the kiosk browser on
 * a hostel laptop sat the paper from the hostel. Now a hall's list applies to
 * whoever is seated in it, whatever the mode; an empty list is still no
 * restriction, and a lab hall still may not have one (`requiresCidrAllowlist`).
 */

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type ContainmentRefusal = "outside_allowlist" | "seb_required" | "recx_browser_required";

export interface ContainmentResult {
  readonly ok: boolean;
  readonly refusal?: ContainmentRefusal;
  readonly message?: string;
  /**
   * The browser check's own verdict behind `refusal` — `absent`,
   * `mismatch`, `not_configured`, … — so Start can tell a candidate in an
   * ordinary browser from one inside SEB with the wrong file, which need
   * opposite advice.
   */
  readonly detail?: string;
  /**
   * Allowlist entries that are not CIDR blocks. A misconfiguration an
   * invigilator has to see, never a reason to refuse a candidate.
   */
  readonly invalidCidrs: readonly string[];
  /** True when no allowlist is configured, so there was nothing to check. */
  readonly networkUnrestricted: boolean;
}

const ok = (over: Partial<ContainmentResult> = {}): ContainmentResult => ({
  ok: true,
  invalidCidrs: [],
  networkUnrestricted: false,
  ...over,
});

/**
 * Check this request against the hall's network allowlist and, for a kiosk
 * assessment, against the SEB keys.
 *
 * Called from the attempt guard, so it runs on the heartbeat, on every
 * telemetry flush, on every snapshot and on submit — which is what makes
 * "leaving the lab network ends the session" true rather than a start-time
 * formality.
 */
export async function checkContainment(args: {
  readonly request: Request;
  readonly attempt: {
    readonly id: string;
    readonly userId: string;
    readonly assessmentId: string;
    readonly examSessionId: string | null;
    readonly proctorMode: string;
    /** The REC Exam Browser sitting, for KIOSK_RECX. Null for every other mode. */
    readonly examBrowserSittingId?: string | null;
  };
  /** False on the heartbeat path, so a refusal is not audited 360 times an hour. */
  readonly audited?: boolean;
  /**
   * Set only by `checkPageContainment`: the signed-in session rendering the
   * page and the one the sitting is locked to. See `pageRenderVouched`.
   */
  readonly pageRender?: { readonly sessionId: string | null; readonly lockSessionId: string | null };
}): Promise<ContainmentResult> {
  const mode = args.attempt.proctorMode as ProctorMode;

  // ── The hall's network ─────────────────────────────────────────────────
  let invalidCidrs: readonly string[] = [];
  let networkUnrestricted = true;
  if (args.attempt.examSessionId !== null) {
    const session = await db.examSession.findUnique({
      where: { id: args.attempt.examSessionId },
      select: { allowedCidrs: true, label: true },
    });
    const result = matchesAnyCidr(await requestIp(), session?.allowedCidrs ?? []);
    invalidCidrs = result.invalid;
    networkUnrestricted = result.empty;
    if (result.invalid.length > 0) {
      console.error(
        `[exam] exam session ${args.attempt.examSessionId} has ${result.invalid.length} unparseable allowlist entries`,
        result.invalid.slice(0, 5),
      );
    }
    if (!result.allowed) {
      if (args.audited !== false) {
        await audit({
          actorId: null,
          action: "assessment.attempt.outside_allowlist",
          entityType: "AssessmentAttempt",
          entityId: args.attempt.id,
          targetUserId: args.attempt.userId,
          sensitivity: "SECURITY",
          metadata: {
            examSessionId: args.attempt.examSessionId,
            // The hall's blocks, never the candidate's address: SPEC §4
            // forbids a raw IP anywhere, and the attempt already stores the
            // hash.
            allowedCidrs: (session?.allowedCidrs ?? []).slice(0, 10),
          },
        });
      }
      return {
        ok: false,
        refusal: "outside_allowlist",
        message:
          "This assessment can only be sat from the exam hall network. Tell your invigilator — if you are in the hall, the network has changed.",
        invalidCidrs,
        networkUnrestricted: false,
      };
    }
  }

  // ── Safe Exam Browser ──────────────────────────────────────────────────
  if (mode === "KIOSK_SEB") {
    const verdict = await verifySebRequest(args.request, args.attempt.examSessionId, args.attempt.assessmentId);
    if (!verdict.ok && !pageRenderVouched(verdict.refusal, args.pageRender)) {
      if (args.audited !== false) {
        await audit({
          actorId: null,
          action: "assessment.attempt.seb_refused",
          entityType: "AssessmentAttempt",
          entityId: args.attempt.id,
          targetUserId: args.attempt.userId,
          sensitivity: "SECURITY",
          metadata: { refusal: verdict.refusal, examSessionId: args.attempt.examSessionId },
        });
      }
      return {
        ok: false,
        refusal: "seb_required",
        message: verdict.message,
        detail: verdict.refusal,
        invalidCidrs,
        networkUnrestricted,
      };
    }
  }

  // ── REC Exam Browser ───────────────────────────────────────────────────
  if (mode === "KIOSK_RECX") {
    /**
     * The expected sitting comes from the ATTEMPT, never from the request.
     * A signature that verifies under some sitting proves only that a
     * holder of some key signed it; the question is whether this attempt's
     * browser did. Reading it off the attempt also means the hot path
     * loads no extra row — `guardAttempt` already has this one — and that
     * clearing the column is what revokes a sitting, which is how
     * `endExamBrowserSitting` ends one.
     */
    const verdict = await verifyExamBrowserRequest({
      request: args.request,
      // Every spelling of the URL the browser could have signed -- never
      // `request.url` alone, whose host Next rewrites (lib/exam/request-url.ts).
      absoluteUrl: requestUrlCandidates(args.request, appUrl()),
      expectedSittingId: args.attempt.examBrowserSittingId ?? null,
      versionFloor: await examBrowserVersionFloor(),
    });
    if (!verdict.ok && !pageRenderVouched(verdict.refusal, args.pageRender)) {
      if (args.audited !== false) {
        await audit({
          actorId: null,
          action: "assessment.attempt.exam_browser_refused",
          entityType: "AssessmentAttempt",
          entityId: args.attempt.id,
          targetUserId: args.attempt.userId,
          sensitivity: "SECURITY",
          metadata: { refusal: verdict.refusal, examSessionId: args.attempt.examSessionId },
        });
      }
      return {
        ok: false,
        refusal: "recx_browser_required",
        message: verdict.message,
        detail: verdict.refusal,
        invalidCidrs,
        networkUnrestricted,
      };
    }
    /**
     * Only on an audited call. The heartbeat runs every fifteen seconds and
     * a write per heartbeat to say "still the same version" buys a line on
     * a screen at the cost of a row lock on every sitting in the hall.
     */
    if (verdict.ok && args.audited !== false) await noteExamBrowserSeen(verdict.sittingId, verdict.version);
  }

  return ok({ invalidCidrs, networkUnrestricted });
}

/**
 * The lowest REC Exam Browser version this deployment accepts, or null for
 * any.
 *
 * A `PlatformSetting` rather than an environment variable, because cutting
 * off a known-bad build is a thing somebody does at 9am from a screen, and
 * a redeploy is not available then (docs/EXAM-BROWSER.md §8).
 */
export async function examBrowserVersionFloor(): Promise<string | null> {
  const row = await db.platformSetting.findUnique({
    where: { key: EXAM_BROWSER_SETTING_KEY },
    select: { value: true },
  });
  const { floor, unreadable } = versionFloorOf(row?.value ?? null);
  if (unreadable) {
    // Saved by somebody, applied by nobody: that should not be silent.
    console.error("[exam-browser] the stored version floor is unreadable and is being ignored");
  }
  return floor;
}

/**
 * The SEB keys for an exam session.
 *
 * SPEC §5: "Keys live in PlatformSetting, rotate per exam session, and are
 * never committed." So they are NOT a column on `ExamSession`: that row is
 * readable by any staff member who can see the hall's roster, and an exam key
 * readable by everyone who can read a roster is not a key. `PlatformSetting`
 * is already the home of things only a super-admin reads.
 *
 * Keyed per exam session, with a platform-wide fallback so a college that
 * uses one .seb file for everything does not have to configure each hall.
 */
export async function sebKeysFor(examSessionId: string | null): Promise<{ configKey: string | null; browserExamKey: string | null }> {
  /**
   * The hall's own pair first (Phase 12z).
   *
   * It lives on `ExamSession` rather than in `PlatformSetting["seb:<id>"]`
   * where this originally looked: a key rotates per sitting and belongs
   * beside the hall's network allowlist, and PlatformSetting is the
   * super-admin's table — a STAFF action writing it would have widened
   * who can write every platform setting, which
   * `tests/repo/platform-setting-writes.test.ts` refused. The old setting
   * key is still read, so a deployment that set one by hand before there
   * was a screen keeps working.
   */
  if (examSessionId) {
    const hall = await db.examSession.findUnique({
      where: { id: examSessionId },
      select: { sebConfigKey: true, sebBrowserExamKey: true },
    });
    const configKey = hall?.sebConfigKey && hall.sebConfigKey !== "" ? hall.sebConfigKey : null;
    const browserExamKey = hall?.sebBrowserExamKey && hall.sebBrowserExamKey !== "" ? hall.sebBrowserExamKey : null;
    if (configKey || browserExamKey) return { configKey, browserExamKey };
  }

  const keys = ["seb"];
  if (examSessionId) keys.unshift(`seb:${examSessionId}`);
  const rows = await db.platformSetting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } });
  // The per-session entry wins over the platform-wide one.
  for (const key of keys) {
    const row = rows.find((candidate) => candidate.key === key);
    if (!row) continue;
    const value = row.value as { configKey?: unknown; browserExamKey?: unknown } | null;
    const configKey = typeof value?.configKey === "string" && value.configKey !== "" ? value.configKey : null;
    const browserExamKey =
      typeof value?.browserExamKey === "string" && value.browserExamKey !== "" ? value.browserExamKey : null;
    if (configKey || browserExamKey) return { configKey, browserExamKey };
  }
  return { configKey: null, browserExamKey: null };
}

/**
 * May a PAGE render be let through a browser check that came back
 * `mismatch`?
 *
 * Only a page render, only a `mismatch`, and only from the session the
 * sitting is locked to. The case it exists for: the App Router re-fetches a
 * page as `…?_rsc=<hash>`, and Next strips that parameter — and the router
 * headers it is a hash of — before middleware or the page can see them
 * (lib/exam/request-url.ts). The URL the exam browser signed is therefore
 * unknowable to a page, and every re-render of a genuine sitting
 * "mismatched": the paper was replaced by a refusal and the candidate lost
 * the Submit button. That is the REC Exam Browser report this fixes.
 *
 * Why it is safe. `mismatch` means the browser's headers WERE sent — for
 * REC Exam Browser, naming this attempt's own sitting, inside the clock
 * window — and only the URL they cover could not be rebuilt. The session
 * is the sitting's lock: the one that pressed Start inside the exam
 * browser (for REC Exam Browser, a session issued only to that window). An
 * ordinary browser has to sign in for itself, which is a different session
 * and is refused exactly as before. API routes never get this: they have
 * the real URL, and verify it exactly.
 */
function pageRenderVouched(
  refusal: string,
  page: { readonly sessionId: string | null; readonly lockSessionId: string | null } | undefined,
): boolean {
  return (
    refusal === "mismatch" &&
    page !== undefined &&
    page.sessionId !== null &&
    page.lockSessionId !== null &&
    page.sessionId === page.lockSessionId
  );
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
 * Every key pair a request for this paper may legitimately carry.
 *
 * The keys an administrator saved, when there are any — a college that
 * hands out its own .seb file says so by saving its key, and that wins.
 * Otherwise the Config Key of the file THIS deployment generates for the
 * paper (packages/shared/src/seb-config.ts), once per origin the request
 * could have been made on, since the file names the origin it was
 * downloaded from. Before this, a paper with no saved key refused every
 * candidate — including every one sitting in Safe Exam Browser with the
 * very file this product gave them.
 */
export async function sebKeySetsFor(args: {
  readonly request: Request;
  readonly examSessionId: string | null;
  readonly assessmentId?: string | null;
}): Promise<SebKeys[]> {
  const saved = await sebKeysFor(args.examSessionId);
  if (saved.configKey || saved.browserExamKey) return [saved];
  if (!args.assessmentId) return [];

  let slug: string | null = null;
  try {
    const paper = await db.assessment.findUnique({ where: { id: args.assessmentId }, select: { slug: true } });
    slug = paper?.slug ?? null;
  } catch (error) {
    console.error("[exam] could not read the paper to derive its SEB key:", error);
  }
  if (!slug) return [];

  const origins = new Set<string>();
  for (const candidate of requestUrlCandidates(args.request, appUrl())) {
    try {
      origins.add(new URL(candidate).origin);
    } catch {
      // Not a URL, so not an origin a file was written for.
    }
  }
  return [...origins].map((origin) => ({
    configKey: sebConfigKey(sebConfigOptionsFor(origin, slug), sha256),
    browserExamKey: null,
  }));
}

/**
 * Verify one request's SEB headers. Exported so the readiness page can
 * report it.
 *
 * Tried against every key pair (`sebKeySetsFor`) and every spelling of the
 * URL SEB hashed (`requestUrlCandidates` × `sebUrlCandidates`): the host the
 * browser used rather than the one Next rewrote it to, and the query string
 * kept — SEB hashes it — with the bare path still accepted.
 */
export async function verifySebRequest(
  request: Request,
  examSessionId: string | null,
  assessmentId?: string | null,
): Promise<SebVerdict> {
  const keySets = await sebKeySetsFor({ request, examSessionId, assessmentId });
  if (keySets.length === 0) {
    return { ok: false, refusal: "not_configured", message: SEB_REFUSAL_MESSAGES.not_configured };
  }
  const presented = {
    configKeyHash: request.headers.get(SEB_CONFIG_KEY_HEADER),
    requestHash: request.headers.get(SEB_REQUEST_HASH_HEADER),
  };
  const urls = [...new Set(requestUrlCandidates(request, appUrl()).flatMap(sebUrlCandidates))];

  let refused: SebVerdict | null = null;
  for (const keys of keySets) {
    for (const absoluteUrl of urls) {
      const verdict = verifySeb({ absoluteUrl, keys, presented, sha256 });
      if (verdict.ok) return verdict;
      // `mismatch` outranks `absent`: headers that were sent and are wrong
      // are the more useful thing to report.
      if (refused === null || verdict.refusal === "mismatch") refused = verdict;
    }
  }
  return refused!;
}

/**
 * The containment check for a PAGE render (Phase 12y.7).
 *
 * `guardAttempt` runs this on every request a sitting makes — the
 * heartbeat, each telemetry flush, each snapshot, the submit — and the
 * attempt PAGE went through none of them. It asked only for a signed-in
 * user with an attempt in progress, and then rendered the paper. So a
 * candidate who started a KIOSK_SEB sitting inside Safe Exam Browser could
 * open the same URL in an ordinary browser and READ EVERY QUESTION; the
 * same hole let a lab-supervised paper be read from off the hall network.
 * They could not submit from there — the routes are guarded — but the
 * questions were the thing worth taking.
 *
 * A page has no `Request` object, so this builds the one SEB hashed: the
 * host the browser actually asked for (not `APP_URL`, which is a
 * deployment's idea of itself and can differ behind a proxy or in
 * development), the path being rendered, and the real headers.
 *
 * Audited, unlike the heartbeat's check: a page load is a person trying to
 * open the paper, which is exactly the event an invigilator should see.
 */
export async function checkPageContainment(args: {
  readonly pathname: string;
  readonly attempt: {
    readonly id: string;
    readonly userId: string;
    readonly assessmentId: string;
    readonly examSessionId: string | null;
    readonly proctorMode: string;
    /** The REC Exam Browser sitting, for KIOSK_RECX. Null for every other mode. */
    readonly examBrowserSittingId?: string | null;
    /** The signed-in session the sitting is locked to (`AssessmentAttempt.lockSessionId`). */
    readonly lockSessionId?: string | null;
  };
}): Promise<ContainmentResult> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token
    ? await db.session.findUnique({ where: { tokenHash: hashSessionToken(token) }, select: { id: true } })
    : null;
  return checkContainment({
    request: await pageRequest(args.pathname),
    attempt: args.attempt,
    audited: true,
    pageRender: { sessionId: session?.id ?? null, lockSessionId: args.attempt.lockSessionId ?? null },
  });
}

/**
 * The `Request` a page render did not get.
 *
 * A server component has headers but no Request, and both the SEB check
 * and the readiness page need the absolute URL SEB hashed. Built from the
 * host the browser actually asked for rather than from `APP_URL`, which
 * is a deployment's idea of itself and can differ behind a proxy or in
 * development — and a URL that differs by one character hashes to
 * something else entirely.
 */
export async function pageRequest(pathname: string): Promise<Request> {
  const incoming = await headers();
  const host = incoming.get("x-forwarded-host") ?? incoming.get("host") ?? new URL(env().APP_URL).host;
  const proto =
    incoming.get("x-forwarded-proto") ?? (/^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https");
  /**
   * The path WITH its query, and the method, as the middleware saw them
   * (lib/exam/request-url.ts). Both exam browsers sign the query, and the
   * App Router re-fetches a page as `?_rsc=…`: rebuilt from the pathname
   * alone, that re-render failed verification and the paper was replaced by
   * a refusal halfway through a sitting. Used only when it is a request for
   * this very page, so one page can never be verified as another.
   */
  const forwarded = forwardedPath(incoming);
  const sameRoute = forwarded !== null && (forwarded === pathname || forwarded.startsWith(`${pathname}?`));
  return new Request(`${proto}://${host}${sameRoute ? forwarded : pathname}`, {
    method: forwardedMethod(incoming) ?? "GET",
    headers: new Headers(incoming),
  });
}
