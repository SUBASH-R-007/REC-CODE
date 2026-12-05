import "server-only";
import {
  hitRateLimit,
  LOGIN_RATE_LIMITS,
  releaseRateLimit,
  resetRateLimit,
  type RateLimitHit,
} from "@/lib/rate-limit";
import { loginLockoutEnabled } from "@/lib/auth/login-lockout";

/**
 * The sign-in budget, shared by every door that checks a password
 * (POST /api/auth/login and the sign-in page's change-password form), so
 * they spend the same buckets.
 *
 * Three buckets, checked before Argon2id:
 *   - `login:src:<account>:<ipHash>` — the strict one (LOGIN_RATE_LIMITS.source):
 *     one account guessed at from one address;
 *   - `login:acct:<account>` — wide: guessing spread across many addresses;
 *   - `login:ip:<ipHash>` — wide: one address spraying many accounts.
 *
 * Keying the strict limit on the source is what stops one person locking
 * out another: five wrong guesses at a classmate's roll number fill the
 * guesser's own bucket, not the classmate's, and a hall of candidates behind
 * one NAT address shares only the wide per-address bucket. With no client
 * address (no trusted proxy) every request shares one source per account,
 * which is the old per-account limit.
 *
 * The super-admin can turn the lock off (`loginLockoutEnabled`). Then only
 * the per-address bucket is charged -- it guards the server, not an
 * account -- or, with no client address, the per-account one in its place.
 */

export interface SignInBudget {
  /** Minutes until a slot frees up, when refused; null when admitted. */
  readonly refusedForMinutes: number | null;
  /** The password was right: give the attempts back and clear the account's failures. */
  succeeded(): Promise<void>;
}

export async function chargeSignInBudget(account: string, ipHash: string | null): Promise<SignInBudget> {
  const accountKey = `login:acct:${account}`;
  const sourceKey = `login:src:${account}:${ipHash ?? "-"}`;
  const lockout = await loginLockoutEnabled();
  const hits: RateLimitHit[] = [];
  if (lockout) hits.push(await hitRateLimit(sourceKey, LOGIN_RATE_LIMITS.source));
  if (lockout || !ipHash) hits.push(await hitRateLimit(accountKey, LOGIN_RATE_LIMITS.account));
  if (ipHash) hits.push(await hitRateLimit(`login:ip:${ipHash}`, LOGIN_RATE_LIMITS.ip));
  const refused = hits.filter((h) => !h.allowed);
  if (refused.length > 0) {
    // The attempt never happened: un-count it from any bucket that
    // admitted it. (Refusals are not audited — they are unbounded under a
    // flood; the failures that led to them were.)
    await Promise.all(hits.filter((h) => h.allowed).map((h) => releaseRateLimit(h)));
    const retryAfterMs = Math.max(...refused.map((h) => h.retryAfterMs));
    return { refusedForMinutes: Math.max(1, Math.ceil(retryAfterMs / 60_000)), succeeded: async () => undefined };
  }
  return {
    refusedForMinutes: null,
    // Success spends no budget, and clears this source's and this account's
    // recent failures so somebody who mistyped a few times is not left near
    // the limit. The per-address bucket keeps other accounts' failures.
    succeeded: async () => {
      await Promise.all([...hits.map((h) => releaseRateLimit(h)), resetRateLimit(accountKey), resetRateLimit(sourceKey)]);
    },
  };
}
