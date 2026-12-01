import "server-only";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { requestIpHash } from "@/lib/ip";
import { dummyPasswordHash, hashPassword, passwordIssues, verifyPassword } from "@/lib/auth/password";
import { destroyAllSessions } from "@/lib/auth/session";
import { secondFactorDemanded } from "@/lib/auth/second-factor";
import { findAccount, SIGN_IN_STATUSES } from "@/lib/auth/sign-in";
import type { ChangePasswordFailure } from "@/lib/auth/change-password-errors";
import {
  hitRateLimit,
  LOGIN_RATE_LIMITS,
  releaseRateLimit,
  resetRateLimit,
  type RateLimitHit,
} from "@/lib/rate-limit";

/**
 * Change a password from the sign-in page: roll number or email, the
 * CURRENT password, and the new one twice (2026-12-01).
 *
 * This replaces the emailed one-time link (`/forgot-password`), because this
 * deployment sends no mail. Without mail a link can never arrive, so the way
 * to a new password is proving the old one. Somebody who has forgotten it
 * asks their department, which sets a temporary password
 * (`setStudentTemporaryPassword`) that they must replace at their next
 * sign-in.
 *
 * It is a sign-in in everything but its result, and is held to the same
 * rules:
 *
 *   * **It spends the sign-in budget.** The buckets are the SAME keys
 *     `signIn` uses, per account and per address. Separate buckets would
 *     double how fast a password can be guessed, by alternating between the
 *     two pages.
 *   * **It does not say which accounts exist.** An unknown account, a
 *     password-less (LMS-only) account and a wrong password all fail as
 *     `credentials`, after a real Argon2id verification against a decoy
 *     hash, so the timing says nothing either. Anything more specific
 *     (inactive, second factor) is said only to somebody holding the
 *     current password.
 *   * **A second factor is not bypassed.** An account that owes a sign-in
 *     code is refused and sent to sign in properly, where Profile →
 *     Settings will change it. Otherwise a stolen password alone could lock
 *     the owner out of an account the code exists to protect.
 *   * **Every session ends**, as `changeMyPassword` does: a change made
 *     because somebody else has the password must not leave them signed in.
 *
 * It also clears `mustChangePassword`: an account holding an initial or
 * temporary password a department set may replace it here. The new password
 * must differ from it, which is the point of that flag.
 *
 * The new password is checked first, before any account is looked up, so a
 * typo in it costs no Argon2id work and none of the guessing budget.
 */

export type ChangePasswordResult = { ok: true } | { ok: false; failure: ChangePasswordFailure };

export interface ChangePasswordInput {
  identifier: string;
  current: string;
  next: string;
  confirm: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function changePasswordWithCurrent(input: ChangePasswordInput): Promise<ChangePasswordResult> {
  const identifier = input.identifier.trim();
  if (identifier.length === 0) return { ok: false, failure: "identifier-missing" };
  if (identifier.length > 254) return { ok: false, failure: "identifier-long" };
  if (input.current.length === 0) return { ok: false, failure: "current-missing" };
  // Bounds the Argon2id input, as sign-in does. No real password is this long.
  if (input.current.length > 1024) return { ok: false, failure: "credentials" };
  if (input.next.length > 1024 || passwordIssues(input.next).length > 0) return { ok: false, failure: "weak" };
  if (input.next !== input.confirm) return { ok: false, failure: "mismatch" };
  if (input.next === input.current) return { ok: false, failure: "same" };

  const [account, ipHash] = await Promise.all([findAccount(identifier), requestIpHash()]);

  const accountKey = `login:acct:${account?.id ?? sha256(identifier.toLowerCase())}`;
  const hits: RateLimitHit[] = [await hitRateLimit(accountKey, LOGIN_RATE_LIMITS.account)];
  if (ipHash) hits.push(await hitRateLimit(`login:ip:${ipHash}`, LOGIN_RATE_LIMITS.ip));
  if (hits.some((h) => !h.allowed)) {
    await Promise.all(hits.filter((h) => h.allowed).map((h) => releaseRateLimit(h)));
    return { ok: false, failure: "rate-limited" };
  }

  const valid = await verifyPassword(input.current, account?.passwordHash ?? (await dummyPasswordHash()));
  if (!account || !account.passwordHash || !valid) {
    if (account) {
      await audit({
        actorId: null,
        action: "auth.password_change_failed",
        entityType: "User",
        entityId: account.id,
        targetUserId: account.id,
        sensitivity: "SECURITY",
        metadata: { via: "sign-in page" },
        ipHash,
      });
    }
    return { ok: false, failure: "credentials" };
  }

  // From here the caller holds the current password, so the account's
  // state may be named. The budget is given back, as a correct sign-in's is.
  await Promise.all([...hits.map((h) => releaseRateLimit(h)), resetRateLimit(accountKey)]);
  if (!SIGN_IN_STATUSES.has(account.status)) return { ok: false, failure: "inactive" };
  if (await secondFactorDemanded(account.id)) return { ok: false, failure: "second-factor" };

  await db.user.update({
    where: { id: account.id },
    data: { passwordHash: await hashPassword(input.next), mustChangePassword: false },
  });
  await audit({
    actorId: account.id,
    action: "auth.password_changed",
    entityType: "User",
    entityId: account.id,
    targetUserId: account.id,
    sensitivity: "SECURITY",
    // Which door, and whether it replaced a password a department had set.
    metadata: { via: "sign-in page", replacedTemporary: account.mustChangePassword },
    ipHash,
  });
  await destroyAllSessions(account.id);
  return { ok: true };
}
