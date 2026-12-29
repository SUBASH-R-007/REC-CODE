import { isAllowedEndpoint, type IdTokenClaims } from "./oidc";

/**
 * Signing in with Google, and which ways of signing in are open
 * (December 2026). The rules with no I/O in them; the fetching and the
 * signature are `apps/web/src/lib/auth/oidc.ts`, shared with REC Learning.
 *
 * **An account is found by its email**, the one on the student's record. An
 * email in a token is only worth that much if Google vouches for it, so
 * `googleEmail` is the rule that matters most here:
 *
 *   * `email_verified` must be exactly `true`;
 *   * the address must be on a domain this deployment names;
 *   * and the token's `hd` claim must name one of those domains too. `hd` is
 *     present only for an account the college's own Google Workspace manages.
 *     Without that check, anybody can make a personal Google account out of
 *     a college-looking address they once had access to, and Google's own
 *     guidance is that the email's domain proves nothing by itself.
 *
 * gmail.com is the one domain with no `hd`: Google itself owns every address
 * on it. It is accepted only when the deployment lists it.
 */

export const GOOGLE_ISSUER = "https://accounts.google.com";
/** Google's documentation allows either spelling in `iss`. */
export const GOOGLE_ISSUER_ALIASES = ["accounts.google.com"] as const;

export const GOOGLE_BUTTON_LABEL = "Sign in with Google";
/** The path the button points at. A GET, because the sign-in page ships no script. */
export const GOOGLE_START_PATH = "/api/auth/google/start";
export const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";

// ── Which ways in are open ─────────────────────────────────────────────────

export const SIGN_IN_METHOD_SETTING_KEY = "security.signIn.method";
export const SIGN_IN_METHODS = ["PASSWORD", "BOTH", "GOOGLE"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/** The stored choice. Anything unreadable, or no row at all, is PASSWORD: Google is only ever on deliberately. */
export function parseSignInMethod(value: unknown): SignInMethod {
  return SIGN_IN_METHODS.find((method) => method === value) ?? "PASSWORD";
}

/**
 * The choice as it applies. With Google not set up on the server, every
 * choice means PASSWORD: a deployment that lost its Google settings must not
 * be one that nobody can sign in to.
 */
export function effectiveSignInMethod(stored: SignInMethod, googleReady: boolean): SignInMethod {
  return googleReady ? stored : "PASSWORD";
}

/**
 * May this role use a password? With "Google only", super-admins still may:
 * it is the way back in when Google, the domain or the client secret breaks,
 * and only they can move the switch.
 */
export function passwordSignInOpen(method: SignInMethod, role: string | null | undefined): boolean {
  return method !== "GOOGLE" || role === "SUPER_ADMIN";
}

// ── Is Google set up on this server? ───────────────────────────────────────

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** `rajalakshmi.edu.in, gmail.com` → a list, or null when empty or when any entry is not a domain. */
export function parseGoogleDomains(value: string | null | undefined): readonly string[] | null {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0 || !entries.every((entry) => DOMAIN.test(entry))) return null;
  return [...new Set(entries)];
}

/**
 * Google refuses a redirect to a bare IP address (loopback excepted) and to
 * plain http. A deployment reached by its address can have every setting
 * right and still send each student to a Google error page, so that state is
 * "not set up", not "ready".
 */
export function googleAcceptsAddress(appUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return false;
  }
  if (!isAllowedEndpoint(appUrl)) return false;
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") return true;
  return !url.hostname.startsWith("[") && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) && url.hostname.includes(".");
}

export type GoogleSetup = "ready" | "missing" | "address";

/** One answer for the sign-in page, both routes and the super-admin's screen. */
export function googleSetup(source: {
  readonly clientId?: string | undefined;
  readonly clientSecret?: string | undefined;
  readonly domains?: string | undefined;
  readonly appUrl?: string | undefined;
}): GoogleSetup {
  if (!source.clientId?.trim() || !source.clientSecret?.trim() || !parseGoogleDomains(source.domains)) return "missing";
  return googleAcceptsAddress(source.appUrl ?? "") ? "ready" : "address";
}

// ── Whose email is it? ─────────────────────────────────────────────────────

export type GoogleEmailProblem = "email-missing" | "email-unverified" | "domain-not-allowed" | "not-a-college-account";

/**
 * Plain ASCII, tested BEFORE lower-casing: some other letters (the Kelvin
 * sign) lower-case into ASCII ones, and would turn one address into another.
 */
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9.-]{1,253}$/;

/** The address an id_token proves, or why it proves none. Call it only after the signature has verified. */
export function googleEmail(
  claims: IdTokenClaims,
  domains: readonly string[],
): { ok: true; email: string } | { ok: false; problem: GoogleEmailProblem } {
  if (typeof claims.email !== "string") return { ok: false, problem: "email-missing" };
  if (!EMAIL.test(claims.email)) return { ok: false, problem: "email-missing" };
  const email = claims.email.toLowerCase();
  const domain = email.slice(email.indexOf("@") + 1);
  if (claims.email_verified !== true) return { ok: false, problem: "email-unverified" };
  if (!domains.includes(domain)) return { ok: false, problem: "domain-not-allowed" };
  if (domain !== "gmail.com") {
    const hosted = typeof claims.hd === "string" ? claims.hd.toLowerCase() : null;
    if (hosted === null || !domains.includes(hosted)) return { ok: false, problem: "not-a-college-account" };
  }
  return { ok: true, email };
}
