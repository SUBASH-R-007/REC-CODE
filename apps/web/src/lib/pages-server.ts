import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { lmsSignInOffered } from "@recx/shared/oidc";
import {
  effectiveSignInMethod,
  googleSetup,
  parseSignInMethod,
  SIGN_IN_METHOD_SETTING_KEY,
  type SignInMethod,
} from "@recx/shared/google-sign-in";
import { brandFromRow, FALLBACK_BRAND, PLATFORM_THEME_ID, type Brand } from "@/lib/brand/brand-core";
import { liveSession } from "@/lib/auth/session-token";
import { processDb } from "@/lib/db-client";

/**
 * Server-side data for the Pages Router — that is, the sign-in page
 * (src/pages/login.tsx) and its _document. Next refuses `server-only` and
 * App Router APIs (next/headers, next/cache's revalidateTag) anywhere in a
 * pages/ import graph, so this module reaches the database through
 * src/lib/db-client.ts rather than src/lib/db.ts — the SAME process-wide
 * client (one pool per process, production included). It is imported only
 * from getServerSideProps and _document.getInitialProps, which Next strips
 * from client bundles (and Prisma would not bundle for a browser anyway).
 */

/**
 * Is signing in through REC Learning offered by this deployment
 * (Phase 16i)?
 *
 * `process.env` directly, and the predicate from `@recx/shared` rather than
 * a second copy of the rule. It cannot go through `src/lib/env.ts` for the
 * reason in the comment above: that module is `server-only`, which Next
 * refuses anywhere in a `pages/` import graph, and this answer is needed by
 * the sign-in page's `getServerSideProps`. Reading three names off
 * `process.env` is the narrowest thing that works; `env.ts` still validates
 * them at boot for every process that uses them.
 */
export function offersLmsSignIn(): boolean {
  // `ProcessEnv` is an index signature, so it has no named properties in
  // common with the predicate's parameter; the three names are read here.
  const { LMS_OIDC_ISSUER, LMS_OIDC_CLIENT_ID, LMS_OIDC_CLIENT_SECRET } = process.env;
  return lmsSignInOffered({ LMS_OIDC_ISSUER, LMS_OIDC_CLIENT_ID, LMS_OIDC_CLIENT_SECRET });
}

/**
 * Which ways in the sign-in page draws (December 2026). The rules are the
 * ones the routes use (`lib/auth/sign-in-method.ts`); only the reading is
 * repeated, for the reason above. The secret may still be a file path here,
 * because `env()` is what loads it: that it is set is all this needs.
 *
 * Unlike the routes, an unreadable setting falls back rather than throws. The
 * page then shows the password form, and the route behind it still decides.
 */
export async function offeredSignInMethod(): Promise<SignInMethod> {
  const e = process.env;
  const ready =
    googleSetup({
      clientId: e.GOOGLE_OIDC_CLIENT_ID,
      clientSecret: e.GOOGLE_OIDC_CLIENT_SECRET ?? e.GOOGLE_OIDC_CLIENT_SECRET_FILE,
      domains: e.GOOGLE_OIDC_DOMAINS,
      appUrl: e.APP_URL ?? "http://localhost:3000",
    }) === "ready";
  if (!ready) return "PASSWORD";
  try {
    const row = await processDb().platformSetting.findUnique({
      where: { key: SIGN_IN_METHOD_SETTING_KEY },
      select: { value: true },
    });
    return effectiveSignInMethod(parseSignInMethod(row?.value), true);
  } catch (error) {
    console.error("[auth] sign-in method unreadable on /login:", error instanceof Error ? error.message : error);
    return "PASSWORD";
  }
}

/** Does this raw session cookie belong to a live session whose account may sign in? */
export async function hasLiveSession(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  return (await liveSession(processDb(), token)) !== null;
}

let lastWarnAt = 0;

/**
 * The active brand, read per request like getBrand() in
 * src/lib/brand/theme.ts: the build never touches the database, and a
 * missing row or an unreachable database yields the REC purple fallback.
 */
export async function brandForPages(): Promise<Brand> {
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return FALLBACK_BRAND;
  try {
    return brandFromRow(
      await processDb().platformTheme.findUnique({
        where: { id: PLATFORM_THEME_ID },
        select: { palette: true, css: true },
      }),
    );
  } catch (error) {
    const now = Date.now();
    if (now - lastWarnAt > 60_000) {
      lastWarnAt = now;
      console.warn(
        "[brand] PlatformTheme unavailable; using the REC purple fallback:",
        error instanceof Error ? error.message : error,
      );
    }
    return FALLBACK_BRAND;
  }
}
