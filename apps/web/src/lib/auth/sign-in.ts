import "server-only";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import type { User } from "@recx/db";
import { passwordSignInOpen, SECOND_FACTOR_PATHS } from "@recx/shared";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { requestIpHash } from "@/lib/ip";
import { dummyPasswordHash, verifyPassword } from "@/lib/auth/password";
import { createSession, destroySession } from "@/lib/auth/session";
import { homeForRole, INITIAL_PASSWORD_PATH } from "@/lib/auth/guards";
import type { SignInFailure } from "@/lib/auth/sign-in-errors";
import { openChallenge, secondFactorBudgetSpent, secondFactorDemanded } from "@/lib/auth/second-factor";
import { chargeSignInBudget } from "@/lib/auth/sign-in-budget";
import { signInMethod } from "@/lib/auth/sign-in-method";

/**
 * Sign in with a roll number or college email and a password — the body of
 * POST /api/auth/login (the sign-in page is a plain HTML form with no
 * JavaScript; see src/pages/login.tsx). There is no public sign-up:
 * accounts come from the REC Learning roster (or the seed), and identity
 * lives there.
 *
 * Failures come back as codes (lib/auth/sign-in-errors.ts); unexpected
 * errors throw for the route handler to log with a reference.
 */

// Messages are failure codes; the sign-in page owns the words.
const loginSchema = z.object({
  identifier: z
    .string({ invalid_type_error: "identifier-missing" })
    .trim()
    .min(1, "identifier-missing")
    .max(254, "identifier-long"),
  password: z
    .string({ invalid_type_error: "password-missing" })
    .min(1, "password-missing")
    // Bounds the Argon2id input; no real password is this long.
    .max(1024, "password-long"),
});

/**
 * Account states that may sign in (mirrors the session check). Exported
 * because a password reset must answer the same question — a link is worth
 * nothing to an account that could not sign in with it — and there must be
 * exactly one answer in the codebase.
 */
export const SIGN_IN_STATUSES = new Set<User["status"]>(["ACTIVE", "SOFT_RESTRICTED"]);

export type SignInResult =
  | { ok: true; home: string }
  /**
   * Phase 16j. The password was right and the account owes a code. NO
   * session exists at this point and none will until the code verifies --
   * `lib/auth/second-factor.ts` has the reasoning. `home` is the page that
   * asks, so the caller treats this exactly like a success for redirect
   * purposes and like a failure for everything else.
   */
  | { ok: true; secondFactor: true; home: string }
  | { ok: false; failure: SignInFailure; retryMinutes?: number };

/**
 * Look the account up by email (contains "@") or roll number. Both columns
 * are unique; the candidate list covers the common case variants while
 * staying on the unique index.
 *
 * Exported for the password-reset request, which has to resolve exactly the
 * same identifiers this page accepts — if the two ever disagreed, somebody
 * could sign in with an identifier they could not reset, or the reverse.
 */
export async function findAccount(identifier: string): Promise<User | null> {
  const variants = [...new Set([identifier, identifier.toLowerCase(), identifier.toUpperCase()])];
  return identifier.includes("@")
    ? db.user.findFirst({ where: { email: { in: variants } } })
    : db.user.findFirst({ where: { collegeId: { in: variants } } });
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function signIn(input: { identifier: unknown; password: unknown }): Promise<SignInResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, failure: (parsed.error.issues[0]?.message ?? "identifier-missing") as SignInFailure };
  }
  const { identifier, password } = parsed.data;

  const [account, ipHash, headerStore, method] = await Promise.all([
    findAccount(identifier),
    requestIpHash(),
    headers(),
    signInMethod(),
  ]);

  // The sign-in budget (lib/auth/sign-in-budget.ts), keyed by the user id
  // when it exists, else the hashed identifier — so a known and an unknown
  // account behave identically. Checked before Argon2id to spare the CPU.
  const budget = await chargeSignInBudget(account?.id ?? sha256(identifier.toLowerCase()), ipHash);
  if (budget.refusedForMinutes !== null) {
    return { ok: false, failure: "rate-limited", retryMinutes: budget.refusedForMinutes };
  }

  // Always run a real Argon2id verification — against a decoy hash for
  // unknown or password-less (LMS-SSO-only) accounts — so response timing
  // does not reveal whether an account exists.
  const valid = await verifyPassword(password, account?.passwordHash ?? (await dummyPasswordHash()));
  /**
   * With "Google only", a password opens super-admin accounts and nothing
   * else. Every other outcome is one answer, `password-off`, after the same
   * work and at the same cost to the budget: a right password for a student,
   * a wrong one, and an account that does not exist. Otherwise this form
   * would still tell a stranger which passwords are right.
   */
  const open = passwordSignInOpen(method, account?.role);
  if (!account || !account.passwordHash || !valid || !open) {
    if (account) {
      await audit({
        actorId: null,
        action: "auth.login_failed",
        entityType: "User",
        entityId: account.id,
        targetUserId: account.id,
        sensitivity: "SECURITY",
        ...(open ? {} : { metadata: { reason: "password-off" } }),
        ipHash,
      });
    }
    return { ok: false, failure: method === "GOOGLE" ? "password-off" : "credentials" };
  }

  // The account state is disclosed only to a caller who proved they hold
  // the password (otherwise it would leak account existence).
  if (!SIGN_IN_STATUSES.has(account.status)) return { ok: false, failure: "inactive" };

  // Success spends no budget, and clears the account's recent failures so
  // a student who mistyped a few times is not left near the limit.
  await budget.succeeded();

  /**
   * Phase 16j. An account with a confirmed second factor gets NO session
   * here: a challenge row, a cookie, and the page that asks for a code.
   * The password alone has created nothing, so there is no half-signed-in
   * session for a guard to get wrong -- every page and action refuses
   * because the viewer is, correctly, signed out.
   *
   * This is checked before the rotation below on purpose: a browser that
   * offers a correct password and then abandons the second step keeps the
   * session it already had, which is the right outcome for a shared
   * machine and the wrong one to discover afterwards.
   */
  if (await secondFactorDemanded(account.id)) {
    // Wrong codes are counted per account across challenges, and a correct
    // password does not clear them: otherwise every sign-in would buy five
    // more guesses. A spent budget opens no challenge at all.
    const spent = await secondFactorBudgetSpent(account.id);
    if (spent !== null) return { ok: false, failure: "rate-limited", retryMinutes: spent };
    await audit({
      actorId: account.id,
      action: "auth.second_factor_required",
      entityType: "User",
      entityId: account.id,
      targetUserId: account.id,
      sensitivity: "SECURITY",
      ipHash,
    });
    await openChallenge(account.id);
    return { ok: true, secondFactor: true, home: SECOND_FACTOR_PATHS.verify };
  }

  // Rotate: drop any session this browser already carried, then mint a new one.
  await destroySession();
  await createSession(account.id, headerStore.get("user-agent"), "PASSWORD");
  await db.user.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
  await audit({
    actorId: account.id,
    action: "auth.login",
    entityType: "User",
    entityId: account.id,
    ipHash,
  });
  /**
   * An account still holding the initial password an admin set lands on the
   * page that replaces it, not on its home. The guards refuse everything
   * else anyway (Phase 11f); this is so the first thing the student sees is
   * the form, rather than a bounce.
   */
  return { ok: true, home: account.mustChangePassword ? INITIAL_PASSWORD_PATH : homeForRole(account.role) };
}

/**
 * Sign in a subject the LMS has already authenticated (Phase 16i).
 *
 * No password is involved and none is checked: the id_token has been
 * verified against the provider's own key before this is called, and the
 * only question left is which account it names.
 *
 * **The roster decides, and nothing here creates an account.** The subject
 * is matched to `User.lmsUserId`, which `/admin/students/import` is the
 * only writer of. A subject with no row is refused — the import reconciles
 * roll numbers, refuses duplicate keys and leaves conflicts to a
 * super-admin, and none of that can happen inside a sign-in.
 *
 * `mustChangePassword` is deliberately NOT consulted. It marks an account
 * still holding an initial password an admin set, and somebody arriving
 * through the LMS has just proved their identity to the system of record —
 * sending them to choose a local password would be asking for the
 * credential this exists to replace.
 */
export async function signInWithLmsSubject(subject: string): Promise<ProviderSignInResult> {
  const account = await db.user.findUnique({
    where: { lmsUserId: subject },
    select: { id: true, role: true, status: true },
  });
  // Not audited against a user, because there is no user; the subject is
  // not recorded either, since it is an identifier from another system
  // for somebody this one does not know.
  if (!account) return { ok: false, failure: "not-enrolled" };
  return finishProviderSignIn(account, "lms");
}

/**
 * Sign in the holder of an email address Google has vouched for (December
 * 2026). `googleEmail` (`@recx/shared`) decides what "vouched for" means,
 * and has already run.
 *
 * The address is matched to `User.email` ignoring capitals, and exactly
 * otherwise. Raw SQL because Prisma's case-insensitive match is ILIKE, where
 * `_` means "any character": `a_b@` would find `acb@`. A unique index on
 * lower(email) makes two matches impossible; asking for two and refusing
 * keeps that true here even if the index were ever dropped.
 *
 * As with REC Learning, the roster decides and nothing here creates or
 * changes an account.
 */
export async function signInWithGoogleEmail(email: string): Promise<ProviderSignInResult> {
  const matches = await db.$queryRaw<Pick<User, "id" | "role" | "status">[]>`
    SELECT id, role::text AS role, status::text AS status
    FROM "User" WHERE lower(email) = ${email.toLowerCase()} LIMIT 2`;
  const account = matches[0];
  if (!account || matches.length !== 1) return { ok: false, failure: "not-enrolled" };
  return finishProviderSignIn(account, "google");
}

export type ProviderSignInResult =
  | { ok: true; home: string }
  | { ok: true; secondFactor: true; home: string }
  | { ok: false; failure: "not-enrolled" | "inactive" | "rate-limited" };

/** From "a provider proved who this is" to a session: the same steps for both providers. */
async function finishProviderSignIn(
  account: Pick<User, "id" | "role" | "status">,
  via: "lms" | "google",
): Promise<ProviderSignInResult> {
  const [ipHash, headerStore] = await Promise.all([requestIpHash(), headers()]);
  if (!SIGN_IN_STATUSES.has(account.status)) {
    await audit({
      actorId: null,
      action: "auth.login_failed",
      entityType: "User",
      entityId: account.id,
      targetUserId: account.id,
      sensitivity: "SECURITY",
      metadata: { via },
      ipHash,
    });
    return { ok: false, failure: "inactive" };
  }

  /**
   * A provider proves who somebody is to the provider; it is one factor. An account
   * with a confirmed second factor is asked for its code here exactly as on
   * the password door (an LMS-linked student later promoted to admin keeps
   * the lmsUserId), so no session exists until the code verifies.
   */
  if (await secondFactorDemanded(account.id)) {
    if ((await secondFactorBudgetSpent(account.id)) !== null) return { ok: false, failure: "rate-limited" };
    await audit({
      actorId: account.id,
      action: "auth.second_factor_required",
      entityType: "User",
      entityId: account.id,
      targetUserId: account.id,
      sensitivity: "SECURITY",
      metadata: { via },
      ipHash,
    });
    await openChallenge(account.id);
    return { ok: true, secondFactor: true, home: SECOND_FACTOR_PATHS.verify };
  }

  await destroySession();
  await createSession(account.id, headerStore.get("user-agent"), via === "google" ? "GOOGLE" : "LMS");
  await db.user.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
  await audit({
    actorId: account.id,
    action: "auth.login",
    entityType: "User",
    entityId: account.id,
    // Which door, so a reader of the log can tell a provider's sign-in from
    // a password one without inferring it from what is missing.
    metadata: { via },
    ipHash,
  });
  return { ok: true, home: homeForRole(account.role) };
}
