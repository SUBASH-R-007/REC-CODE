import type { DbTx } from "@recx/db";
import { signInMethod } from "@/lib/auth/sign-in-method";
import { ValidationError } from "@/lib/errors";

/**
 * ACTIVE SUPER_ADMIN accounts, counted under one transaction-scoped advisory
 * lock. Every role or status change that can remove a super-admin (the
 * role action, the status actions and the BULK_STATUS_CHANGE executor) counts
 * through this, so two concurrent changes are serialised. Without it, two
 * super-admins demoting each other each lock only their own target row, each
 * count two, and both commit, leaving none. The lock is taken before the
 * count and held until the transaction ends.
 */
export async function countActiveSuperAdminsLocked(tx: DbTx): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('super-admin-set'))`;
  return tx.user.count({ where: { role: "SUPER_ADMIN", status: "ACTIVE" } });
}

/**
 * With "Google only", a super-admin's password is the way back in when Google
 * breaks, and an account from the roster may have none. Called at the end of
 * a change that took a super-admin away, inside its transaction: throwing
 * undoes the change.
 */
export async function assertSuperAdminWithPassword(tx: DbTx): Promise<void> {
  if ((await signInMethod()) !== "GOOGLE") return;
  const left = await tx.user.count({ where: { role: "SUPER_ADMIN", status: "ACTIVE", passwordHash: { not: null } } });
  if (left > 0) return;
  throw new ValidationError(
    "This is the last active super-admin with a password. While sign-in is “Google only”, keep one as the way back in.",
  );
}
