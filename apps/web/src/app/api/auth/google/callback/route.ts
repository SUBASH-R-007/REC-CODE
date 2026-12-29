import { cookies } from "next/headers";
import { googleEmail } from "@recx/shared/google-sign-in";
import { googleSignInConfig } from "@/lib/auth/google";
import { exchangeCode, verifyIdToken } from "@/lib/auth/oidc";
import {
  GOOGLE_COOKIE_PATH,
  GOOGLE_COOKIES,
  GOOGLE_NONCE_COOKIE,
  GOOGLE_RETURN_COOKIE,
  GOOGLE_STATE_COOKIE,
  GOOGLE_VERIFIER_COOKIE,
} from "@/lib/auth/oidc-cookies";
import { safeReturnPath } from "@/lib/auth/return-path";
import { signInWithGoogleEmail } from "@/lib/auth/sign-in";
import { signInMethod } from "@/lib/auth/sign-in-method";
import { isProduction } from "@/lib/env";
import { seeOther } from "@/lib/http/form-body";
import { requestIpHash } from "@/lib/ip";
import { GOOGLE_SIGN_IN_RATE_LIMIT, hitRateLimit, releaseRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/google/callback — the way back from Google (December 2026).
 *
 * The order is the security of it, and is REC Learning's: the cookies are
 * spent first, then `state` is compared, then the code is exchanged over the
 * back channel, then the token's signature and claims are checked, then what
 * its email proves, and only then is an account looked up.
 *
 * Every refusal is a CODE on /login, whose sentence is in
 * `lib/auth/sign-in-errors.ts`; nothing from the query string is rendered,
 * and no email address is logged. The super-admin's switch is read again
 * here: a sign-in begun before Google was turned off does not finish after.
 */
export async function GET(request: Request): Promise<Response> {
  const refuse = (code: string) => seeOther(`/login?error=${code}`);

  const jar = await cookies();
  const state = jar.get(GOOGLE_STATE_COOKIE)?.value;
  const nonce = jar.get(GOOGLE_NONCE_COOKIE)?.value;
  const verifier = jar.get(GOOGLE_VERIFIER_COOKIE)?.value;
  const returnTo = safeReturnPath(jar.get(GOOGLE_RETURN_COOKIE)?.value);
  for (const name of GOOGLE_COOKIES) {
    jar.set(name, "", { httpOnly: true, sameSite: "lax", secure: isProduction(), path: GOOGLE_COOKIE_PATH, maxAge: 0 });
  }

  const config = googleSignInConfig();
  if (!config || (await signInMethod()) === "PASSWORD") return refuse("google-off");

  const query = new URL(request.url).searchParams;
  if (!state || !nonce || !verifier) return refuse("google-expired");
  // Before anything else in the query is believed, `error` included.
  if (query.get("state") !== state) return refuse("google-failed");
  const providerError = query.get("error");
  if (providerError) {
    if (providerError === "access_denied") return refuse("google-cancelled");
    console.warn(`[auth] Google refused the sign-in: ${providerError.replace(/[^\w.-]/g, "").slice(0, 64)}`);
    return refuse("google-failed");
  }
  const code = query.get("code");
  if (!code) return refuse("google-failed");

  try {
    // Each attempt from here costs a request to Google. Only failures count:
    // a hall behind one address signs in without touching the limit.
    const ipHash = await requestIpHash();
    const hit = ipHash ? await hitRateLimit(`login:google:${ipHash}`, GOOGLE_SIGN_IN_RATE_LIMIT) : null;
    if (hit && !hit.allowed) {
      return refuse(`rate-limited&retry=${Math.max(1, Math.ceil(hit.retryAfterMs / 60_000))}`);
    }

    const exchanged = await exchangeCode({ config, code, codeVerifier: verifier });
    if (!exchanged) {
      console.warn("[auth] Google did not exchange the code (check the client secret and the registered address)");
      return refuse("google-failed");
    }
    const verified = await verifyIdToken(exchanged.idToken, { config, nonce });
    if (!verified.ok) {
      console.warn(`[auth] Google id_token rejected: ${String(verified.problem)}`);
      return refuse("google-failed");
    }
    const proven = googleEmail(verified.claims, config.domains);
    if (!proven.ok) {
      console.warn(`[auth] Google account refused: ${proven.problem}`);
      return refuse("google-wrong-account");
    }

    const result = await signInWithGoogleEmail(proven.email);
    if (!result.ok) return refuse(result.failure === "rate-limited" ? "rate-limited&retry=15" : `google-${result.failure}`);
    if (hit) await releaseRateLimit(hit);

    // Back to the exam page, unless a second factor is still owed. Somebody
    // who owes a first password is sent to choose one by that page's guard.
    return seeOther(returnTo && !("secondFactor" in result) ? returnTo : result.home);
  } catch (error) {
    console.error(`[auth] Google sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
    return refuse("google-failed");
  }
}
