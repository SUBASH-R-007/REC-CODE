"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { hashInitialPassword } from "@/lib/auth/password";
import { requireAdminScopeAction, requireScopedStudent } from "@/lib/auth/scope";
import { destroyAllSessions } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { RateLimitError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";
import { hitRateLimit, TEMPORARY_PASSWORD_RATE_LIMIT } from "@/lib/rate-limit";

/**
 * /admin/students/[id] mutations. An ADMIN never changes an account's
 * status here — that is super-admin work. The two mutations, both on an
 * in-scope student and both audited: ending every session ("Sign out
 * everywhere"), and setting a temporary password the student must replace.
 */

const reasonSchema = z
  .string()
  .trim()
  .min(5, "Give a reason of at least 5 characters — it is recorded in the audit log.")
  .max(500, "Keep the reason under 500 characters.");

const signOutSchema = z.object({
  userId: z.string().trim().min(1).max(64),
  reason: reasonSchema,
});
export type ForceSignOutInput = z.input<typeof signOutSchema>;

export async function forceSignOutStudent(input: ForceSignOutInput): Promise<ActionResult<{ userId: string }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = signOutSchema.parse(input);
    const student = await requireScopedStudent(scope, parsed.userId);
    await destroyAllSessions(student.scopedId);
    await audit({
      actorId: user.id,
      action: "student.sessions.revoked",
      entityType: "User",
      entityId: student.scopedId,
      targetUserId: student.scopedId,
      sensitivity: "SENSITIVE",
      metadata: { reason: parsed.reason },
      ipHash: await requestIpHash(),
    });
    revalidatePath(`/admin/students/${student.scopedId}`);
    return { userId: student.scopedId };
  }, "forceSignOutStudent");
}

const temporaryPasswordSchema = z.object({
  userId: z.string().trim().min(1).max(64),
  password: z.string().min(1, "Choose a temporary password.").max(1024),
  confirm: z.string().max(1024),
  reason: reasonSchema,
});
export type SetStudentTemporaryPasswordInput = z.input<typeof temporaryPasswordSchema>;

/**
 * Set a temporary password for one in-scope student (2026-12-01).
 *
 * The way back in for somebody who has forgotten their password, now that
 * there is no emailed link (this deployment sends no mail). It is the
 * initial-password mechanism (Phase 11f) applied to an existing account:
 *
 *   * **The student must replace it.** `mustChangePassword` is set, so the
 *     guards refuse everything until they choose their own at
 *     `/account/new-password`, and the new one must differ from this. A
 *     password a coordinator chose, and may have said out loud, is good for
 *     exactly one sign-in.
 *   * **The same policy as any password**, refused with the same words
 *     (`hashInitialPassword`).
 *   * **Every session ends.** Whoever was signed in as the student, possibly
 *     the reason the password is being reset, is signed out.
 *   * **Audited with the reason, never the password.**
 *
 * The scope check is the same as "Sign out everywhere": an ADMIN reaches only
 * the students their scope covers, and a missing or out-of-scope id gives
 * the same not-found.
 */
export async function setStudentTemporaryPassword(
  input: SetStudentTemporaryPasswordInput,
): Promise<ActionResult<{ userId: string }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = temporaryPasswordSchema.parse(input);
    if (parsed.password !== parsed.confirm) throw new ValidationError("The two passwords do not match.");
    const student = await requireScopedStudent(scope, parsed.userId);
    const hit = await hitRateLimit(`temporary-password:${user.id}`, TEMPORARY_PASSWORD_RATE_LIMIT);
    if (!hit.allowed) throw new RateLimitError();
    const passwordHash = await hashInitialPassword(parsed.password);

    await db.user.update({
      where: { id: student.scopedId },
      data: { passwordHash, mustChangePassword: true },
    });
    await destroyAllSessions(student.scopedId);
    await audit({
      actorId: user.id,
      action: "student.password.temporary_set",
      entityType: "User",
      entityId: student.scopedId,
      targetUserId: student.scopedId,
      sensitivity: "SECURITY",
      metadata: { reason: parsed.reason },
      ipHash: await requestIpHash(),
    });
    revalidatePath(`/admin/students/${student.scopedId}`);
    return { userId: student.scopedId };
  }, "setStudentTemporaryPassword");
}
