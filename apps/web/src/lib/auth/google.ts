import "server-only";
import {
  GOOGLE_CALLBACK_PATH,
  GOOGLE_ISSUER,
  GOOGLE_ISSUER_ALIASES,
  googleSetup,
  parseGoogleDomains,
  type GoogleSetup,
} from "@recx/shared";
import type { OidcClientConfig } from "@/lib/auth/oidc";
import { env } from "@/lib/env";

/**
 * This deployment as a client of Google (December 2026). The flow, the
 * signature and the claim checks are REC Learning's (`lib/auth/oidc.ts`);
 * what an email must prove is `@recx/shared`'s `googleEmail`.
 */
export interface GoogleSignInConfig extends OidcClientConfig {
  /** Accounts on these domains may sign in, and no others. */
  readonly domains: readonly string[];
}

function sources() {
  const e = env();
  return {
    clientId: e.GOOGLE_OIDC_CLIENT_ID,
    clientSecret: e.GOOGLE_OIDC_CLIENT_SECRET,
    domains: e.GOOGLE_OIDC_DOMAINS,
    appUrl: e.APP_URL,
  };
}

/** Where Google sends people back to: the address to register with it, exactly. */
export function googleRedirectUri(): string {
  return `${env().APP_URL.replace(/\/+$/, "")}${GOOGLE_CALLBACK_PATH}`;
}

export function googleSetupState(): GoogleSetup {
  return googleSetup(sources());
}

/** The settings, or null while Google cannot work here. */
export function googleSignInConfig(): GoogleSignInConfig | null {
  const from = sources();
  const domains = parseGoogleDomains(from.domains);
  if (googleSetup(from) !== "ready" || !from.clientId || !from.clientSecret || !domains) return null;
  return {
    issuer: env().GOOGLE_OIDC_ISSUER ?? GOOGLE_ISSUER,
    issuerAliases: env().GOOGLE_OIDC_ISSUER ? [] : GOOGLE_ISSUER_ALIASES,
    clientId: from.clientId,
    clientSecret: from.clientSecret,
    redirectUri: googleRedirectUri(),
    domains,
  };
}
