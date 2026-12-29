import "server-only";
import { effectiveSignInMethod, type GoogleSetup, type SignInMethod } from "@recx/shared";
import { googleRedirectUri, googleSetupState, googleSignInConfig } from "@/lib/auth/google";
import { safeExamBrowserInUse, storedSignInMethod } from "@/lib/auth/sign-in-method";
import { db } from "@/lib/db";

/** Reads for the "How people sign in" card (SUPER_ADMIN; the page and the action guard themselves). */

const PROOF_DAYS = 30;

/**
 * Has anybody signed in with Google here in the last month? The audit log
 * rather than sessions, because signing out deletes a session. A sign-in
 * that Google finished and that then asked for an authenticator code counts:
 * Google's half worked.
 */
export async function googleSignInProven(): Promise<boolean> {
  const row = await db.auditLog.findFirst({
    where: {
      action: { in: ["auth.login", "auth.second_factor_required"] },
      createdAt: { gte: new Date(Date.now() - PROOF_DAYS * 24 * 60 * 60_000) },
      metadata: { path: ["via"], equals: "google" },
    },
    select: { id: true },
  });
  return row !== null;
}

export interface SignInMethodOverview {
  /** What applies now: always PASSWORD while Google is not set up. */
  readonly method: SignInMethod;
  /** What is saved. It differs from `method` only while Google is not set up. */
  readonly stored: SignInMethod;
  readonly setup: GoogleSetup;
  readonly redirectUri: string;
  readonly domains: readonly string[];
  readonly proven: boolean;
  /** Accounts that may sign in, are not super-admins, and whose email Google sign-in would refuse. */
  readonly outside: number;
  /** Upcoming or open papers and published problems that need Safe Exam Browser. */
  readonly seb: { readonly papers: number; readonly problems: number };
}

export async function signInMethodOverview(): Promise<SignInMethodOverview> {
  const setup = googleSetupState();
  const domains = googleSignInConfig()?.domains ?? [];
  const [stored, proven, outside, seb] = await Promise.all([
    storedSignInMethod(),
    setup === "ready" ? googleSignInProven() : false,
    setup === "ready"
      ? db.user.count({
          where: {
            role: { not: "SUPER_ADMIN" },
            status: { in: ["ACTIVE", "SOFT_RESTRICTED"] },
            NOT: { OR: domains.map((domain) => ({ email: { endsWith: `@${domain}`, mode: "insensitive" as const } })) },
          },
        })
      : 0,
    safeExamBrowserInUse(),
  ]);
  return {
    method: effectiveSignInMethod(stored, setup === "ready"),
    stored,
    setup,
    redirectUri: googleRedirectUri(),
    domains,
    proven,
    outside,
    seb,
  };
}
