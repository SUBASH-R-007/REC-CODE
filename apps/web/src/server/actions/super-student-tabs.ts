"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@recx/db";
import {
  STUDENT_SECTION_KEYS,
  STUDENT_TABS_SETTING_KEY,
  isStudentSectionKey,
  parseStudentTabsSetting,
  type StudentSectionKey,
} from "@recx/shared/student-tabs"; // the subpath, not the barrel: see lib/student-tabs.ts
import { audit } from "@/lib/audit";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";

/**
 * Which sections students can see (PlatformSetting "studentTabs"),
 * SUPER_ADMIN only (capability "settings.write"). Audited SENSITIVE with the
 * hidden list before and after and a reason. Takes effect on the next
 * request: the shell and the section guards read the setting per request.
 */

const inputSchema = z.object({
  hidden: z
    .array(z.string().refine(isStudentSectionKey, "That is not a section students can be shown or not."))
    .max(STUDENT_SECTION_KEYS.length),
  reason: z
    .string()
    .trim()
    .min(10, "Give a reason of at least 10 characters. It is recorded in the audit log.")
    .max(500, "Keep the reason under 500 characters."),
});
export type SetStudentTabsInput = z.input<typeof inputSchema>;

export async function setStudentTabs(input: SetStudentTabsInput): Promise<ActionResult<{ hidden: StudentSectionKey[] }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = inputSchema.parse(input);
    // Registry order, no duplicates: the same normalisation the readers apply.
    const hidden = [...parseStudentTabsSetting({ hidden: parsed.hidden }).hidden];

    const before = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"setting:" + STUDENT_TABS_SETTING_KEY}))`;
      const row = await tx.platformSetting.findUnique({ where: { key: STUDENT_TABS_SETTING_KEY } });
      const current = [...parseStudentTabsSetting(row?.value).hidden];
      if (current.length === hidden.length && current.every((key, i) => key === hidden[i])) {
        throw new ValidationError("Nothing would change. Switch a section on or off first.");
      }
      const value = { hidden } as Prisma.InputJsonObject;
      await tx.platformSetting.upsert({
        where: { key: STUDENT_TABS_SETTING_KEY },
        create: { key: STUDENT_TABS_SETTING_KEY, value, updatedById: actor.id },
        update: { value, updatedById: actor.id },
      });
      return current;
    });

    await audit({
      actorId: actor.id,
      action: "settings.student_tabs_changed",
      entityType: "PlatformSetting",
      entityId: STUDENT_TABS_SETTING_KEY,
      sensitivity: "SENSITIVE",
      metadata: { from: { hidden: before }, to: { hidden }, reason: parsed.reason },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/tabs");
    // Every student page carries the shell, so the whole tree is stale.
    revalidatePath("/", "layout");
    return { hidden };
  }, "setStudentTabs");
}
