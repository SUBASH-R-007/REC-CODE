import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { authorizeUrl } from "@recx/shared/oidc";
import { GOOGLE_START_PATH } from "@recx/shared/google-sign-in";
import { googleSignInConfig } from "@/lib/auth/google";
import { discover, newOpaqueValue, newPkce } from "@/lib/auth/oidc";
import {
  GOOGLE_COOKIE_PATH,
  GOOGLE_NONCE_COOKIE,
  GOOGLE_RETURN_COOKIE,
  GOOGLE_STATE_COOKIE,
  GOOGLE_VERIFIER_COOKIE,
  OIDC_COOKIE_SECONDS,
} from "@/lib/auth/oidc-cookies";
import { RETURN_PARAM, safeReturnPath } from "@/lib/auth/return-path";
import { signInMethod } from "@/lib/auth/sign-in-method";
import { isProduction } from "@/lib/env";
import { seeOther } from "@/lib/http/form-body";

export const dynamic = "force-dynamic";

/** Set on the one hop to the registered address, so there is never a second. */
const HOPPED = "hop";

/**
 * GET /api/auth/google/start — begin a sign-in with Google (December 2026).
 *
 * The same three values as REC Learning's (`../../oidc/start/route.ts` says
 * what each is for): `state`, `nonce` and the PKCE verifier, each in an
 * httpOnly cookie that lives ten minutes and is sent only to these routes.
 * A GET, because the sign-in page has no script and nothing the platform
 * owns changes here.
 */
export async function GET(request: Request): Promise<Response> {
  const config = googleSignInConfig();
  if (!config || (await signInMethod()) === "PASSWORD") return seeOther("/login?error=google-off");

  const url = new URL(request.url);
  const returnTo = safeReturnPath(url.searchParams.get(RETURN_PARAM));
  const registered = new URL(config.redirectUri);

  let destination: string;
  if (request.headers.get("host") !== registered.host && !url.searchParams.has(HOPPED)) {
    /**
     * The site answers on more than one address, and Google returns people to
     * exactly one. Cookies set on another address would not be there when
     * they came back, so start again on the registered one, once. The
     * address is the deployment's own APP_URL, never the request's.
     */
    const hop = new URL(GOOGLE_START_PATH, registered);
    hop.searchParams.set(HOPPED, "1");
    if (returnTo) hop.searchParams.set(RETURN_PARAM, returnTo);
    destination = hop.toString();
  } else {
    try {
      const discovery = await discover(config);
      const { verifier, challenge } = newPkce();
      const state = newOpaqueValue();
      const nonce = newOpaqueValue();
      destination = authorizeUrl({
        authorizationEndpoint: discovery.authorizationEndpoint,
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        state,
        nonce,
        codeChallenge: challenge,
        hostedDomain: config.domains.length === 1 ? config.domains[0] : undefined,
      });

      const jar = await cookies();
      const common = {
        httpOnly: true,
        // Lax, not Strict: Google's redirect back is a cross-site navigation.
        sameSite: "lax" as const,
        secure: isProduction(),
        path: GOOGLE_COOKIE_PATH,
        maxAge: OIDC_COOKIE_SECONDS,
      };
      jar.set(GOOGLE_STATE_COOKIE, state, common);
      jar.set(GOOGLE_NONCE_COOKIE, nonce, common);
      jar.set(GOOGLE_VERIFIER_COOKIE, verifier, common);
      // Always written, so an earlier attempt's exam page cannot linger.
      jar.set(GOOGLE_RETURN_COOKIE, returnTo ?? "", { ...common, maxAge: returnTo ? OIDC_COOKIE_SECONDS : 0 });
    } catch (error) {
      console.error(`[auth] Google sign-in could not start: ${error instanceof Error ? error.message : String(error)}`);
      return seeOther("/login?error=google-unavailable");
    }
  }

  // Absolute because it leaves this address: to Google, or to the registered
  // one. Named in ALLOWED in tests/repo/form-redirects.test.ts.
  const response = NextResponse.redirect(destination, { status: 303 });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
