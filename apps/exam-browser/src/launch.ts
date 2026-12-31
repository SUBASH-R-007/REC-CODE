import { EXAM_BROWSER_SCHEME, parseExamBrowserLaunchUrl } from "@recx/shared/exam-browser";
import type { Sitting } from "./sitting";

/**
 * Turning a `recx-exam://launch?…` URL into a sitting.
 *
 * Two steps, and the first one is the security step: the launch URL is
 * attacker-reachable (any page the candidate visits can open a custom
 * scheme), so its origin is checked against the build's own list before
 * anything is sent anywhere. `parseExamBrowserLaunchUrl` does that, and
 * `docs/EXAM-BROWSER.md` §5 says what it is for.
 */

export const EXCHANGE_PATH = "/api/exam/browser/exchange";

/** The launch URL in an argv, if there is one. Windows and Linux pass it as an argument. */
export function launchUrlIn(argv: readonly string[]): string | null {
  return argv.find((arg) => arg.startsWith(`${EXAM_BROWSER_SCHEME}://`)) ?? null;
}

export type LaunchOutcome =
  | { readonly ok: true; readonly sitting: Sitting }
  | { readonly ok: false; readonly reason: string };

/**
 * Spend the launch token and receive the sitting key.
 *
 * The one request this application makes without a signature, because the
 * key it would sign with is what comes back. Everything after it is
 * signed.
 *
 * `fetchImpl` is injected so the whole flow is testable without a network
 * or an Electron runtime; `main.ts` passes the exam session's `fetch`,
 * which trusts the operating system's certificates (Node's own does not).
 */
export async function exchange(args: {
  readonly launchUrl: string;
  readonly allowedOrigins: readonly string[];
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<LaunchOutcome> {
  const parsed = parseExamBrowserLaunchUrl(args.launchUrl, args.allowedOrigins);
  if (!parsed.ok) {
    /**
     * Named precisely in the log and vaguely on screen. `bad_origin` is
     * the interesting one — it means something tried to point this
     * application at a server it was not shipped to talk to, which is
     * worth an invigilator's attention and is not the candidate's fault.
     */
    return { ok: false, reason: parsed.reason };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? 15_000);
  try {
    const doFetch = args.fetchImpl ?? fetch;
    const response = await doFetch(`${parsed.origin}${EXCHANGE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: parsed.token }),
      signal: controller.signal,
      // No cookies in either direction: this application has none, and a
      // launch must never depend on one being present.
      credentials: "omit",
      redirect: "error",
    });

    const body = (await response.json().catch(() => null)) as
      | {
          sittingId?: unknown;
          sittingKey?: unknown;
          assessmentId?: unknown;
          assessmentSlug?: unknown;
          landingPath?: unknown;
          sessionToken?: unknown;
          sessionExpiresAt?: unknown;
          error?: unknown;
        }
      | null;

    if (!response.ok) {
      return { ok: false, reason: typeof body?.error === "string" ? body.error : `exchange_failed_${response.status}` };
    }
    if (
      typeof body?.sittingId !== "string" ||
      typeof body.sittingKey !== "string" ||
      typeof body.assessmentId !== "string" ||
      typeof body.assessmentSlug !== "string" ||
      typeof body.sessionToken !== "string" ||
      typeof body.sessionExpiresAt !== "string"
    ) {
      return { ok: false, reason: "exchange_malformed" };
    }

    /**
     * Required, not optional (Phase 14g). An older server that answered
     * without a session would hand this window a paper it cannot open: the
     * first navigation would be redirected to the sign-in form, inside a
     * frame with no address bar. `exchange_malformed` sends the candidate to
     * their invigilator instead, which is the right person to tell that the
     * deployment and the installed build do not match.
     */
    const sessionExpiresAtMs = Date.parse(body.sessionExpiresAt);
    if (!Number.isFinite(sessionExpiresAtMs)) return { ok: false, reason: "exchange_malformed" };

    return {
      ok: true,
      sitting: {
        sittingId: body.sittingId,
        sittingKey: body.sittingKey,
        origin: parsed.origin,
        assessmentId: body.assessmentId,
        assessmentSlug: body.assessmentSlug,
        // December 2026: where the window opens -- a paper's readiness page
        // or a practice problem. Optional, so a server from before then still
        // works; anything that is not a plain same-origin path is ignored.
        landingPath: safeLandingPath(body.landingPath),
        sessionToken: body.sessionToken,
        sessionExpiresAtMs,
      },
    };
  } catch (error) {
    // The message, never the token: this function holds one, and a stack
    // trace in a log file is a place a credential should never reach.
    return { ok: false, reason: networkFailure(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why the request never got an answer. Chromium puts its own code in the
 * message (`net::ERR_CERT_AUTHORITY_INVALID`) and names every one "Error",
 * so a certificate nobody trusts used to read as a launch gone stale.
 */
function networkFailure(error: unknown): string {
  if (!(error instanceof Error)) return "exchange_failed";
  if (error.name === "AbortError") return error.name;
  if (/net::ERR_CERT_/.test(error.message)) return "untrusted_server";
  if (/net::ERR_/.test(error.message)) return "unreachable";
  return error.name;
}

/** What the candidate reads when a launch does not work. */
export const LAUNCH_FAILURE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_a_launch: "This did not come from a readiness check. Open the exam from REC Code and press Launch.",
  bad_origin:
    "This launch pointed somewhere this exam browser is not allowed to go. Do not enter your password. Tell your invigilator.",
  bad_token: "This launch was not readable. Go back to the readiness check and press Launch again.",
  exchange_malformed: "The server answered in a way this version does not understand. Tell your invigilator.",
  untrusted_server:
    "This computer does not trust the exam server's certificate, so nothing was opened. Open REC Code at https://rajalakshmieducation.net and press Launch there. If it happens again, tell your invigilator.",
  unreachable: "The exam server could not be reached. Check the network and launch again from the readiness check.",
  AbortError: "The server did not answer in time. Check the network and launch again from the readiness check.",
});

/**
 * The server's `landingPath`, only if it is a path on the origin the window
 * is locked to: one leading slash, no scheme, no host, no backslash, no
 * control characters. Anything else is dropped and the window opens the
 * readiness page built from the slug, as every earlier build did.
 */
export function safeLandingPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}
