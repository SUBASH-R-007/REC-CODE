import "server-only";
import { db } from "@/lib/db";

/**
 * The super-admin's switch for the wrong-password lock (trial-run request).
 *
 * ON (the default, and what an absent row means): the sign-in budget as it
 * has always been -- five wrong passwords for one account from one address,
 * thirty for one account from anywhere, then a wait of up to five minutes.
 *
 * OFF: no account is ever locked for wrong passwords. One bucket stays,
 * because it protects the SERVER rather than an account: a hundred failed
 * sign-ins from one address in five minutes are refused, so a script cannot
 * make the server run Argon2 without end (each check costs real CPU and
 * memory). A hall of students behind one address does not reach it with
 * typos -- a correct password gives its attempt back. With no client address
 * known (no trusted proxy in front), the per-account bucket plays that part
 * instead, since there is no address to count by.
 *
 * Stored as the string "false" to turn it off, like the second-factor
 * switch. Read on every password check, so it is cached for a few seconds
 * per process: a flood of sign-ins must not become a flood of reads. A
 * setting that cannot be read leaves the lock ON.
 */
export const LOGIN_LOCKOUT_SETTING_KEY = "security.loginLockout.enabled";

const CACHE_MS = 10_000;
let cached: { readonly at: number; readonly enabled: boolean } | null = null;

export async function loginLockoutEnabled(now: number = Date.now()): Promise<boolean> {
  if (cached !== null && now - cached.at >= 0 && now - cached.at < CACHE_MS) return cached.enabled;
  let enabled = true;
  try {
    const row = await db.platformSetting.findUnique({
      where: { key: LOGIN_LOCKOUT_SETTING_KEY },
      select: { value: true },
    });
    enabled = row?.value !== "false";
  } catch {
    enabled = true;
  }
  cached = { at: now, enabled };
  return enabled;
}

/** After the switch moves, so this process does not wait out its cache. */
export function forgetLoginLockoutSetting(): void {
  cached = null;
}
