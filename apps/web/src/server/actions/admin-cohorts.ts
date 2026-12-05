"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@recx/db";
import { audit } from "@/lib/audit";
import {
  listScopedStudents,
  requireAdminScopeAction,
  requireScopedStudent,
  scopedStudentWhere,
} from "@/lib/auth/scope";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";
import { cohortNameKey, normaliseCohortName, parseMemberIdentifiers, MAX_MEMBERS_PER_ADD } from "@/lib/admin/named-cohorts";

/**
 * Named cohorts (December 2026): "a student is not restricted to a single
 * cohort". A named cohort is a group an admin puts together from any
 * classes -- "Placement batch 1", "Trial group" -- and an assessment can be
 * set for chosen cohorts alone (admin-assessments#setAssessmentAudience).
 *
 * Who may do what, and why:
 *   - Any ADMIN or SUPER_ADMIN may make, rename and fill a cohort. A
 *     cohort is college-wide, so a placement group can span departments.
 *   - Members are added and removed only within the actor's AdminScope,
 *     like every other staff write on a student. An ADMIN adding roll
 *     numbers outside their scope is told those roll numbers were not
 *     found, which is also what an unknown roll number gets -- so the
 *     form cannot be used to probe who exists elsewhere.
 *   - A cohort is deleted only when no paper is set for it (the database
 *     refuses too: ON DELETE RESTRICT), and, for an ADMIN, only when every
 *     member is in their scope -- deleting the cohort removes them all.
 *
 * Being in a cohort grants nothing by itself: no admin sees a student
 * through a cohort that is not in their AdminScope already.
 */

const idSchema = z.string().trim().min(1).max(64);

const nameSchema = z
  .string()
  .transform(normaliseCohortName)
  .pipe(z.string().min(1, "Give the cohort a name.").max(80, "Keep the name under 80 characters."));

const descriptionSchema = z
  .string()
  .trim()
  .max(500, "Keep the description under 500 characters.")
  .optional()
  .transform((value) => (value ? value : null));

function revalidateCohort(cohortId?: string): void {
  revalidatePath("/admin/cohorts");
  if (cohortId) revalidatePath(`/admin/cohorts/${cohortId}`);
}

/** A unique-name clash, said in words. */
function isNameClash(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

// ── Make, rename, delete ───────────────────────────────────────────────────

const createSchema = z.object({ name: nameSchema, description: descriptionSchema });
export type CreateNamedCohortInput = z.input<typeof createSchema>;

export async function createNamedCohort(input: CreateNamedCohortInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = createSchema.parse(input);
    let cohort: { id: string };
    try {
      cohort = await db.namedCohort.create({
        data: {
          name: parsed.name,
          nameKey: cohortNameKey(parsed.name),
          description: parsed.description,
          createdById: user.id,
        },
        select: { id: true },
      });
    } catch (error) {
      if (isNameClash(error)) throw new ConflictError("A cohort already has that name.");
      throw error;
    }
    await audit({
      actorId: user.id,
      action: "cohort.created",
      entityType: "NamedCohort",
      entityId: cohort.id,
      metadata: { name: parsed.name },
      ipHash: await requestIpHash(),
    });
    revalidateCohort();
    return cohort;
  }, "createNamedCohort");
}

const updateSchema = z.object({ cohortId: idSchema, name: nameSchema, description: descriptionSchema });
export type UpdateNamedCohortInput = z.input<typeof updateSchema>;

export async function updateNamedCohort(input: UpdateNamedCohortInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = updateSchema.parse(input);
    const current = await db.namedCohort.findUnique({
      where: { id: parsed.cohortId },
      select: { id: true, name: true, description: true },
    });
    if (!current) throw new NotFoundError("That cohort was not found.");
    if (current.name === parsed.name && current.description === parsed.description) return { id: current.id };
    try {
      await db.namedCohort.update({
        where: { id: current.id },
        data: { name: parsed.name, nameKey: cohortNameKey(parsed.name), description: parsed.description },
      });
    } catch (error) {
      if (isNameClash(error)) throw new ConflictError("A cohort already has that name.");
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundError("That cohort was not found.");
      }
      throw error;
    }
    await audit({
      actorId: user.id,
      action: "cohort.renamed",
      entityType: "NamedCohort",
      entityId: current.id,
      metadata: { from: current.name, to: parsed.name },
      ipHash: await requestIpHash(),
    });
    revalidateCohort(current.id);
    return { id: current.id };
  }, "updateNamedCohort");
}

const deleteSchema = z.object({ cohortId: idSchema, confirmName: z.string().max(200) });
export type DeleteNamedCohortInput = z.input<typeof deleteSchema>;

/**
 * Delete a cohort and every membership in it. Refused while any paper is
 * set for it, and, for an ADMIN, while it holds anybody outside their
 * scope. The name must be typed, because the memberships do not come back.
 */
export async function deleteNamedCohort(input: DeleteNamedCohortInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = deleteSchema.parse(input);

    const name = await db.$transaction(async (tx) => {
      // Locked, so no membership or paper can be added to it while we look.
      const locked = await tx.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT "id", "name" FROM "NamedCohort" WHERE "id" = ${parsed.cohortId} FOR UPDATE`;
      const cohort = locked[0];
      if (!cohort) throw new NotFoundError("That cohort was not found.");
      if (normaliseCohortName(parsed.confirmName) !== cohort.name) {
        throw new ValidationError("Type the cohort's name exactly to delete it.");
      }
      const papers = await tx.assessmentAudience.findMany({
        where: { cohortId: cohort.id },
        select: { assessment: { select: { title: true } } },
        take: 5,
      });
      if (papers.length > 0) {
        throw new ValidationError(
          `Assessments are set for this cohort (${papers.map((p) => p.assessment.title).join(", ")}). ` +
            "Take it out of their audience first.",
        );
      }
      const counts = await tx.namedCohort.findUnique({
        where: { id: cohort.id },
        select: { _count: { select: { members: true } } },
      });
      const inScope = await tx.namedCohortMember.count({
        where: { cohortId: cohort.id, user: scopedStudentWhere(scope) },
      });
      if ((counts?._count.members ?? 0) > inScope) {
        throw new ValidationError(
          "This cohort has students outside your scope, and deleting it would remove them too. " +
            "A super-admin, or an admin who covers them, can delete it.",
        );
      }
      await tx.namedCohort.delete({ where: { id: cohort.id } });
      return cohort.name;
    });

    await audit({
      actorId: user.id,
      action: "cohort.deleted",
      entityType: "NamedCohort",
      entityId: parsed.cohortId,
      sensitivity: "SENSITIVE",
      metadata: { name },
      ipHash: await requestIpHash(),
    });
    revalidateCohort(parsed.cohortId);
    return { id: parsed.cohortId };
  }, "deleteNamedCohort");
}

// ── Members ────────────────────────────────────────────────────────────────

async function requireCohort(cohortId: string): Promise<{ id: string; name: string }> {
  const cohort = await db.namedCohort.findUnique({ where: { id: cohortId }, select: { id: true, name: true } });
  if (!cohort) throw new NotFoundError("That cohort was not found.");
  return cohort;
}

/** A membership insert that lost a race with deleting the cohort. */
function cohortGone(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003";
}

export interface MembersAdded {
  readonly added: number;
  /** Already in the cohort; nothing to do. */
  readonly already: number;
  /** Typed but matched nobody in the actor's scope. */
  readonly notFound: readonly string[];
}

const addMembersSchema = z.object({ cohortId: idSchema, identifiers: z.string().max(200_000) });
export type AddCohortMembersInput = z.input<typeof addMembersSchema>;

/**
 * Add students by roll number or email, pasted one per line (or separated
 * by commas or spaces). Matching is case-insensitive, as the roster import's
 * is. Anybody not matched in the actor's scope comes back in `notFound`.
 */
export async function addCohortMembers(input: AddCohortMembersInput): Promise<ActionResult<MembersAdded>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = addMembersSchema.parse(input);
    const wanted = parseMemberIdentifiers(parsed.identifiers);
    if (wanted.length === 0) throw new ValidationError("Enter at least one roll number or email.");
    if (wanted.length > MAX_MEMBERS_PER_ADD) {
      throw new ValidationError(`Add at most ${MAX_MEMBERS_PER_ADD} students at a time.`);
    }
    const cohort = await requireCohort(parsed.cohortId);

    const emails = wanted.filter((w) => w.includes("@"));
    const rolls = wanted.filter((w) => !w.includes("@"));
    const students = await listScopedStudents(
      scope,
      {
        OR: [
          ...(rolls.length > 0 ? [{ collegeId: { in: rolls, mode: "insensitive" as const } }] : []),
          ...(emails.length > 0 ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
        ],
      },
      MAX_MEMBERS_PER_ADD * 2,
    );
    const matched = new Set(students.flatMap((s) => [s.collegeId.toLowerCase(), s.email.toLowerCase()]));
    const notFound = wanted.filter((w) => !matched.has(w.toLowerCase()));

    const result = await addStudents(cohort.id, students, user.id);
    await audit({
      actorId: user.id,
      action: "cohort.members_added",
      entityType: "NamedCohort",
      entityId: cohort.id,
      metadata: { name: cohort.name, added: result.added, already: result.already, notFound: notFound.length, by: "list" },
      ipHash: await requestIpHash(),
    });
    revalidateCohort(cohort.id);
    return { ...result, notFound };
  }, "addCohortMembers");
}

const addClassSchema = z
  .object({
    cohortId: idSchema,
    batchYear: z.union([z.string().trim(), z.number()]).transform((value, ctx) => {
      if (value === "") return null;
      const n = Number(value);
      if (!Number.isInteger(n) || n < 2000 || n > 2100) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The batch must be a year between 2000 and 2100." });
        return z.NEVER;
      }
      return n;
    }),
    departmentCode: z.string().trim().max(16).transform((v) => v || null),
    section: z.string().trim().max(4).optional().transform((v) => v || null),
  })
  .superRefine((value, ctx) => {
    if (value.batchYear === null && value.departmentCode === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["batchYear"], message: "Give a batch, a department, or both." });
    }
    if (value.section !== null && (value.batchYear === null || value.departmentCode === null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["section"], message: "A section needs a batch and a department too." });
    }
  });
export type AddClassToCohortInput = z.input<typeof addClassSchema>;

/**
 * Add every current student of a class (batch, department, section) in the
 * actor's scope: active and soft-restricted accounts, the ones expected to
 * sit a paper. A student who later joins the class is not added: a cohort
 * is a list of people, not a rule.
 */
export async function addClassToCohort(input: AddClassToCohortInput): Promise<ActionResult<Omit<MembersAdded, "notFound">>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = addClassSchema.parse(input);
    const cohort = await requireCohort(parsed.cohortId);
    const students = await listScopedStudents(
      scope,
      {
        status: { in: ["ACTIVE", "SOFT_RESTRICTED"] },
        ...(parsed.batchYear === null ? {} : { batchYear: parsed.batchYear }),
        ...(parsed.departmentCode === null ? {} : { departmentCode: parsed.departmentCode }),
        ...(parsed.section === null ? {} : { section: parsed.section }),
      },
      MAX_MEMBERS_PER_ADD + 1,
    );
    if (students.length === 0) throw new ValidationError("No current student in your scope is in that class.");
    if (students.length > MAX_MEMBERS_PER_ADD) {
      throw new ValidationError(`That class has more than ${MAX_MEMBERS_PER_ADD} students; add a section at a time.`);
    }
    const result = await addStudents(cohort.id, students, user.id);
    await audit({
      actorId: user.id,
      action: "cohort.members_added",
      entityType: "NamedCohort",
      entityId: cohort.id,
      metadata: {
        name: cohort.name,
        added: result.added,
        already: result.already,
        by: "class",
        batchYear: parsed.batchYear === null ? "" : String(parsed.batchYear),
        departmentCode: parsed.departmentCode ?? "",
        section: parsed.section ?? "",
      },
      ipHash: await requestIpHash(),
    });
    revalidateCohort(cohort.id);
    return result;
  }, "addClassToCohort");
}

async function addStudents(
  cohortId: string,
  students: ReadonlyArray<{ scopedId: string }>,
  actorId: string,
): Promise<{ added: number; already: number }> {
  if (students.length === 0) return { added: 0, already: 0 };
  try {
    const inserted = await db.namedCohortMember.createMany({
      data: students.map((s) => ({ cohortId, userId: s.scopedId, addedById: actorId })),
      skipDuplicates: true,
    });
    return { added: inserted.count, already: students.length - inserted.count };
  } catch (error) {
    if (cohortGone(error)) throw new NotFoundError("That cohort was deleted meanwhile.");
    throw error;
  }
}

const oneMemberSchema = z.object({ cohortId: idSchema, userId: idSchema });
export type CohortMemberInput = z.input<typeof oneMemberSchema>;

/** Put one in-scope student in a cohort (from their page). */
export async function addStudentToCohort(input: CohortMemberInput): Promise<ActionResult<{ added: boolean }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = oneMemberSchema.parse(input);
    const student = await requireScopedStudent(scope, parsed.userId);
    const cohort = await requireCohort(parsed.cohortId);
    const { added } = await addStudents(cohort.id, [student], user.id);
    if (added > 0) {
      await audit({
        actorId: user.id,
        action: "cohort.member_added",
        entityType: "NamedCohort",
        entityId: cohort.id,
        targetUserId: student.scopedId,
        metadata: { name: cohort.name },
        ipHash: await requestIpHash(),
      });
    }
    revalidateCohort(cohort.id);
    revalidatePath(`/admin/students/${student.scopedId}`);
    return { added: added > 0 };
  }, "addStudentToCohort");
}

/** Take one in-scope student out of a cohort. */
export async function removeCohortMember(input: CohortMemberInput): Promise<ActionResult<{ removed: boolean }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = oneMemberSchema.parse(input);
    const student = await requireScopedStudent(scope, parsed.userId);
    const cohort = await requireCohort(parsed.cohortId);
    const removed = await db.namedCohortMember.deleteMany({
      where: { cohortId: cohort.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
    });
    if (removed.count > 0) {
      await audit({
        actorId: user.id,
        action: "cohort.member_removed",
        entityType: "NamedCohort",
        entityId: cohort.id,
        targetUserId: student.scopedId,
        metadata: { name: cohort.name },
        ipHash: await requestIpHash(),
      });
    }
    revalidateCohort(cohort.id);
    revalidatePath(`/admin/students/${student.scopedId}`);
    return { removed: removed.count > 0 };
  }, "removeCohortMember");
}
