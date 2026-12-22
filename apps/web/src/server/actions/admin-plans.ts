"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Prisma, type DbTx, type StudyPlanKind } from "@recx/db";
import { audit } from "@/lib/audit";
import {
  listScopedStudents,
  requireAdminScopeAction,
  requireScopedStudent,
  scopedStudentSql,
  scopedStudentWhere,
} from "@/lib/auth/scope";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";
import { MAX_MEMBERS_PER_ADD, parseMemberIdentifiers } from "@/lib/admin/named-cohorts";
import { recountStudyPlan } from "@/lib/plans/recount";
import { PLAN_KINDS } from "@/components/plans/kinds";

/**
 * /admin/sheets and /admin/tracks mutations (StudyPlan kind SHEET / TRACK).
 * Plans are college-wide content, so these need no student scope; every one
 * is ADMIN / SUPER_ADMIN and audited (NORMAL, entityType StudyPlan).
 *
 * Every write runs in a transaction that first locks the plan row and
 * refuses while the plan is seed-managed (the seed would overwrite the edit:
 * detach it first). The kind always comes from the row. There is no delete —
 * unpublish instead, because deleting a plan would delete students'
 * enrolments — and the slug never changes after creation. Item changes
 * recount the plan and every enrolment (lib/plans/recount.ts).
 *
 * Enrolment mode (December 2026). A sheet is either SELF-enrolled, as every
 * plan always was, or STAFF-enrolled: staff put students on it and take them
 * off, and students can neither enrol nor leave (actions/plans.ts). Staff
 * enrol only students in their own AdminScope, exactly as they add students
 * to a named cohort, and somebody outside it is reported as not found. A
 * track is always SELF (CHECK "StudyPlan_staff_enrollment_sheet_only").
 */

const ADMIN_PATH: Record<StudyPlanKind, string> = { SHEET: "/admin/sheets", TRACK: "/admin/tracks" };

const idSchema = z.string().trim().min(1).max(64);
const titleSchema = z.string().trim().min(3, "The title needs at least 3 characters.").max(120, "Keep the title under 120 characters.");
const descriptionSchema = z
  .string()
  .trim()
  .min(10, "The description needs at least 10 characters.")
  .max(2000, "Keep the description under 2,000 characters.");
const sortOrderSchema = z.coerce.number().int("The order must be a whole number.").min(0).max(10_000);
const sectionTitleSchema = z.string().trim().min(1, "Give the section a title.").max(120, "Keep the section title under 120 characters.");
const reasonSchema = z
  .string()
  .trim()
  .min(5, "Give a reason of at least 5 characters — it is recorded in the audit log.")
  .max(500, "Keep the reason under 500 characters.");
/** Lower-case, URL-safe and permanent (narrower than isPlanSlug, which also reads old mixed-case links). */
const slugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{2,79}$/, "Use 3–80 lower-case letters, digits and hyphens, starting with a letter or digit.");

interface LockedPlan {
  id: string;
  slug: string;
  kind: StudyPlanKind;
  seedManaged: boolean;
  published: boolean;
  enrollmentMode: "SELF" | "STAFF";
}

/** Lock the plan row for this transaction and refuse while it is seed-managed. */
async function lockPlan(tx: DbTx, planId: string, opts: { allowSeedManaged?: boolean } = {}): Promise<LockedPlan> {
  const rows = await tx.$queryRaw<LockedPlan[]>`
    SELECT id, slug, kind::text AS kind, "seedManaged", published, "enrollmentMode"::text AS "enrollmentMode"
    FROM "StudyPlan" WHERE id = ${planId} FOR UPDATE`;
  const plan = rows[0];
  if (!plan) throw new NotFoundError("That study plan was not found.");
  if (plan.seedManaged && !opts.allowSeedManaged) {
    throw new ConflictError("This plan is managed by the seed. Detach it from the seed first, then edit it.");
  }
  return plan;
}

async function lockSection(tx: DbTx, sectionId: string): Promise<{ plan: LockedPlan; sectionId: string; sortOrder: number }> {
  const section = await tx.studyPlanSection.findUnique({ where: { id: sectionId }, select: { id: true, planId: true } });
  if (!section) throw new NotFoundError("That section was not found.");
  const plan = await lockPlan(tx, section.planId);
  const fresh = await tx.studyPlanSection.findUnique({ where: { id: sectionId }, select: { sortOrder: true, planId: true } });
  if (!fresh || fresh.planId !== plan.id) throw new NotFoundError("That section was not found.");
  return { plan, sectionId, sortOrder: fresh.sortOrder };
}

function revalidatePlan(plan: Pick<LockedPlan, "id" | "kind" | "slug">) {
  revalidatePath(ADMIN_PATH[plan.kind]);
  revalidatePath(`${ADMIN_PATH[plan.kind]}/${plan.id}`);
  revalidatePath(PLAN_KINDS[plan.kind].basePath);
  revalidatePath(`${PLAN_KINDS[plan.kind].basePath}/${plan.slug}`);
}

async function touch(tx: DbTx, planId: string, actorId: string) {
  await tx.studyPlan.update({ where: { id: planId }, data: { updatedById: actorId } });
}

async function record(actorId: string, action: string, planId: string, metadata: Prisma.InputJsonObject) {
  await audit({
    actorId,
    action,
    entityType: "StudyPlan",
    entityId: planId,
    sensitivity: "NORMAL",
    metadata,
    ipHash: await requestIpHash(),
  });
}

/** Renumber a section's items 0..n-1 in their current order. */
async function renumberItems(tx: DbTx, sectionId: string) {
  const items = await tx.studyPlanItem.findMany({
    where: { sectionId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, sortOrder: true },
  });
  for (const [i, item] of items.entries()) {
    if (item.sortOrder !== i) await tx.studyPlanItem.update({ where: { id: item.id }, data: { sortOrder: i } });
  }
}

async function renumberSections(tx: DbTx, planId: string) {
  const sections = await tx.studyPlanSection.findMany({
    where: { planId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, sortOrder: true },
  });
  for (const [i, s] of sections.entries()) {
    if (s.sortOrder !== i) await tx.studyPlanSection.update({ where: { id: s.id }, data: { sortOrder: i } });
  }
}

// ── Plans ──────────────────────────────────────────────────────────────

const enrollmentModeSchema = z.enum(["SELF", "STAFF"], {
  errorMap: () => ({ message: "Choose who enrolls students." }),
});

const createSchema = z
  .object({
    kind: z.enum(["SHEET", "TRACK"]),
    slug: slugSchema,
    title: titleSchema,
    description: descriptionSchema,
    sortOrder: sortOrderSchema,
    /** Left out: SELF, as every plan was before the choice existed. */
    enrollmentMode: enrollmentModeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "TRACK" && value.enrollmentMode === "STAFF") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["enrollmentMode"], message: "Only a sheet can be enrolled by staff." });
    }
  });
export type CreateStudyPlanInput = z.input<typeof createSchema>;

/** Create an unpublished, admin-managed plan and open its editor. */
export async function createStudyPlan(input: CreateStudyPlanInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = createSchema.parse(input);
    let id: string;
    try {
      const created = await db.studyPlan.create({
        data: {
          slug: parsed.slug,
          kind: parsed.kind,
          title: parsed.title,
          description: parsed.description,
          sortOrder: parsed.sortOrder,
          enrollmentMode: parsed.enrollmentMode ?? "SELF",
          published: false,
          seedManaged: false,
          createdById: user.id,
          updatedById: user.id,
        },
        select: { id: true },
      });
      id = created.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ValidationError("That slug is already used by another plan. Choose another.");
      }
      throw error;
    }
    await record(user.id, "plan.created", id, {
      kind: parsed.kind,
      slug: parsed.slug,
      enrollmentMode: parsed.enrollmentMode ?? "SELF",
    });
    revalidatePath(ADMIN_PATH[parsed.kind]);
    redirect(`${ADMIN_PATH[parsed.kind]}/${id}`);
  }, "createStudyPlan");
}

const duplicateSchema = z.object({ planId: idSchema, title: titleSchema }).strict();
export type DuplicateStudyPlanInput = z.input<typeof duplicateSchema>;

/**
 * Copy a sheet or track, with its sections and problems, into a new one:
 * unpublished, nobody enrolled, and never seed-managed -- so copying a
 * seeded plan is the way to have an edited version beside it.
 */
export async function duplicateStudyPlan(input: DuplicateStudyPlanInput): Promise<ActionResult<{ id: string; kind: StudyPlanKind }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = duplicateSchema.parse(input);
    const source = await db.studyPlan.findUnique({
      where: { id: parsed.planId },
      select: {
        slug: true,
        kind: true,
        description: true,
        sortOrder: true,
        enrollmentMode: true,
        sections: {
          orderBy: { sortOrder: "asc" },
          select: {
            title: true,
            sortOrder: true,
            hidden: true,
            items: { orderBy: { sortOrder: "asc" }, select: { problemId: true, sortOrder: true } },
          },
        },
      },
    });
    if (!source) throw new NotFoundError("That study plan was not found.");
    const slug = `${source.slug.toLowerCase().slice(0, 66).replace(/-+$/, "")}-copy-${randomBytes(3).toString("hex")}`;
    const created = await db.$transaction(
      async (tx) => {
        const plan = await tx.studyPlan.create({
          data: {
            slug,
            kind: source.kind,
            title: parsed.title,
            description: source.description,
            sortOrder: source.sortOrder,
            enrollmentMode: source.enrollmentMode,
            published: false,
            seedManaged: false,
            createdById: user.id,
            updatedById: user.id,
          },
          select: { id: true },
        });
        for (const section of source.sections) {
          const copy = await tx.studyPlanSection.create({
            data: { planId: plan.id, title: section.title, sortOrder: section.sortOrder, hidden: section.hidden },
            select: { id: true },
          });
          await tx.studyPlanItem.createMany({ data: section.items.map((i) => ({ ...i, planId: plan.id, sectionId: copy.id })) });
        }
        await recountStudyPlan(tx, plan.id);
        return plan;
      },
      { timeout: 30_000 },
    );
    await record(user.id, "plan.created", created.id, {
      kind: source.kind,
      slug,
      enrollmentMode: source.enrollmentMode,
      copiedFrom: source.slug,
    });
    revalidatePath(ADMIN_PATH[source.kind]);
    return { id: created.id, kind: source.kind };
  }, "duplicateStudyPlan");
}

const updateSchema = z.object({
  planId: idSchema,
  title: titleSchema,
  description: descriptionSchema,
  sortOrder: sortOrderSchema,
});
export type UpdateStudyPlanInput = z.input<typeof updateSchema>;

export async function updateStudyPlan(input: UpdateStudyPlanInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = updateSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockPlan(tx, parsed.planId);
      await tx.studyPlan.update({
        where: { id: locked.id },
        data: { title: parsed.title, description: parsed.description, sortOrder: parsed.sortOrder, updatedById: user.id },
      });
      return locked;
    });
    await record(user.id, "plan.updated", plan.id, { kind: plan.kind, slug: plan.slug });
    revalidatePlan(plan);
    return { id: plan.id };
  }, "updateStudyPlan");
}

const publishSchema = z.object({ planId: idSchema, published: z.boolean() });
export type SetStudyPlanPublishedInput = z.input<typeof publishSchema>;

export async function setStudyPlanPublished(input: SetStudyPlanPublishedInput): Promise<ActionResult<{ published: boolean }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = publishSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockPlan(tx, parsed.planId);
      if (locked.published === parsed.published) {
        throw new ValidationError(parsed.published ? "This plan is already published." : "This plan is already unpublished.");
      }
      if (parsed.published) {
        const { itemsTotal } = await recountStudyPlan(tx, locked.id);
        if (itemsTotal === 0) {
          // Problems only in hidden sections do not count (December 2026).
          const anyItem = await tx.studyPlanItem.count({ where: { planId: locked.id } });
          throw new ValidationError(
            anyItem > 0
              ? "Every section with problems is hidden. Show one before publishing."
              : "Add at least one problem before publishing.",
          );
        }
      }
      await tx.studyPlan.update({ where: { id: locked.id }, data: { published: parsed.published, updatedById: user.id } });
      return locked;
    });
    await record(user.id, parsed.published ? "plan.published" : "plan.unpublished", plan.id, {
      kind: plan.kind,
      slug: plan.slug,
    });
    revalidatePlan(plan);
    return { published: parsed.published };
  }, "setStudyPlanPublished");
}

const detachSchema = z.object({ planId: idSchema, reason: reasonSchema });
export type DetachPlanFromSeedInput = z.input<typeof detachSchema>;

/** Hand a seeded plan over to /admin: the seed sync leaves it alone from now on. */
export async function detachPlanFromSeed(input: DetachPlanFromSeedInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = detachSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockPlan(tx, parsed.planId, { allowSeedManaged: true });
      if (!locked.seedManaged) throw new ValidationError("This plan is not managed by the seed.");
      await tx.studyPlan.update({ where: { id: locked.id }, data: { seedManaged: false, updatedById: user.id } });
      return locked;
    });
    await record(user.id, "plan.detached_from_seed", plan.id, { kind: plan.kind, slug: plan.slug, reason: parsed.reason });
    revalidatePlan(plan);
    return { id: plan.id };
  }, "detachPlanFromSeed");
}

// ── Sections ───────────────────────────────────────────────────────────

const addSectionSchema = z.object({ planId: idSchema, title: sectionTitleSchema });
export type AddPlanSectionInput = z.input<typeof addSectionSchema>;

export async function addPlanSection(input: AddPlanSectionInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = addSectionSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const plan = await lockPlan(tx, parsed.planId);
      const last = await tx.studyPlanSection.findFirst({
        where: { planId: plan.id },
        orderBy: { sortOrder: "desc" },
        select: { sortOrder: true },
      });
      const section = await tx.studyPlanSection.create({
        data: { planId: plan.id, title: parsed.title, sortOrder: (last?.sortOrder ?? -1) + 1 },
        select: { id: true },
      });
      await touch(tx, plan.id, user.id);
      return { plan, sectionId: section.id };
    });
    await record(user.id, "plan.section.added", out.plan.id, { sectionId: out.sectionId, title: parsed.title });
    revalidatePlan(out.plan);
    return { id: out.sectionId };
  }, "addPlanSection");
}

const renameSectionSchema = z.object({ sectionId: idSchema, title: sectionTitleSchema });
export type RenamePlanSectionInput = z.input<typeof renameSectionSchema>;

export async function renamePlanSection(input: RenamePlanSectionInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = renameSectionSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockSection(tx, parsed.sectionId);
      await tx.studyPlanSection.update({ where: { id: parsed.sectionId }, data: { title: parsed.title } });
      await touch(tx, locked.plan.id, user.id);
      return locked.plan;
    });
    await record(user.id, "plan.section.renamed", plan.id, { sectionId: parsed.sectionId, title: parsed.title });
    revalidatePlan(plan);
    return { id: parsed.sectionId };
  }, "renamePlanSection");
}

const moveSectionSchema = z.object({ sectionId: idSchema, direction: z.enum(["up", "down"]) });
export type MovePlanSectionInput = z.input<typeof moveSectionSchema>;

export async function movePlanSection(input: MovePlanSectionInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = moveSectionSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockSection(tx, parsed.sectionId);
      await renumberSections(tx, locked.plan.id);
      const sections = await tx.studyPlanSection.findMany({
        where: { planId: locked.plan.id },
        orderBy: { sortOrder: "asc" },
        select: { id: true, sortOrder: true },
      });
      const at = sections.findIndex((s) => s.id === parsed.sectionId);
      const swap = parsed.direction === "up" ? at - 1 : at + 1;
      const other = sections[swap];
      const self = sections[at];
      if (!other || !self) throw new ValidationError(`This section is already ${parsed.direction === "up" ? "first" : "last"}.`);
      await tx.studyPlanSection.update({ where: { id: self.id }, data: { sortOrder: other.sortOrder } });
      await tx.studyPlanSection.update({ where: { id: other.id }, data: { sortOrder: self.sortOrder } });
      await touch(tx, locked.plan.id, user.id);
      return locked.plan;
    });
    await record(user.id, "plan.section.moved", plan.id, { sectionId: parsed.sectionId, direction: parsed.direction });
    revalidatePlan(plan);
    return { id: parsed.sectionId };
  }, "movePlanSection");
}

const sectionHiddenSchema = z.object({ sectionId: idSchema, hidden: z.boolean() });
export type SetPlanSectionHiddenInput = z.input<typeof sectionHiddenSchema>;

/**
 * Hide a sheet's section from students, or show it again (December 2026).
 * A hidden section is not on the student's page and its problems do not
 * count toward anybody's progress, so the plan and every enrolment are
 * recounted: hiding can complete a student, showing can un-complete one,
 * and solves made meanwhile count once it is shown. Sheets only. A
 * published sheet keeps at least one problem students can see: hiding the
 * last one is refused (unpublish it first), as publishing an empty sheet is.
 */
export async function setPlanSectionHidden(
  input: SetPlanSectionHiddenInput,
): Promise<ActionResult<{ hidden: boolean; itemsTotal: number }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = sectionHiddenSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const locked = await lockSection(tx, parsed.sectionId);
      if (locked.plan.kind !== "SHEET") throw new ValidationError("Only a sheet's sections can be hidden.");
      const section = await tx.studyPlanSection.findUniqueOrThrow({
        where: { id: parsed.sectionId },
        select: { title: true, hidden: true },
      });
      if (section.hidden === parsed.hidden) {
        throw new ValidationError(parsed.hidden ? "This section is already hidden." : "Students can already see this section.");
      }
      await tx.studyPlanSection.update({ where: { id: parsed.sectionId }, data: { hidden: parsed.hidden } });
      const { itemsTotal } = await recountStudyPlan(tx, locked.plan.id);
      if (parsed.hidden && locked.plan.published && itemsTotal === 0) {
        throw new ValidationError(
          "Students would have no problems left on this published sheet. Show another section first, or unpublish the sheet.",
        );
      }
      await touch(tx, locked.plan.id, user.id);
      return { plan: locked.plan, title: section.title, itemsTotal };
    });
    await record(user.id, parsed.hidden ? "plan.section.hidden" : "plan.section.shown", out.plan.id, {
      kind: out.plan.kind,
      slug: out.plan.slug,
      sectionId: parsed.sectionId,
      title: out.title,
      itemsTotal: out.itemsTotal,
    });
    revalidatePlan(out.plan);
    return { hidden: parsed.hidden, itemsTotal: out.itemsTotal };
  }, "setPlanSectionHidden");
}

const sectionIdSchema = z.object({ sectionId: idSchema });
export type DeletePlanSectionInput = z.input<typeof sectionIdSchema>;

/** Delete a section and its items, then recount the plan and its enrolments. */
export async function deletePlanSection(input: DeletePlanSectionInput): Promise<ActionResult<{ itemsTotal: number }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = sectionIdSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const locked = await lockSection(tx, parsed.sectionId);
      const removed = await tx.studyPlanItem.count({ where: { sectionId: parsed.sectionId } });
      await tx.studyPlanSection.delete({ where: { id: parsed.sectionId } });
      await renumberSections(tx, locked.plan.id);
      const { itemsTotal } = await recountStudyPlan(tx, locked.plan.id);
      if (itemsTotal === 0 && locked.plan.published) {
        await tx.studyPlan.update({ where: { id: locked.plan.id }, data: { published: false } });
      }
      await touch(tx, locked.plan.id, user.id);
      return { plan: locked.plan, itemsTotal, removed };
    });
    await record(user.id, "plan.section.deleted", out.plan.id, {
      sectionId: parsed.sectionId,
      itemsRemoved: out.removed,
      itemsTotal: out.itemsTotal,
    });
    revalidatePlan(out.plan);
    return { itemsTotal: out.itemsTotal };
  }, "deletePlanSection");
}

// ── Items ──────────────────────────────────────────────────────────────

const PROBLEM_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

const addItemsSchema = z.object({
  planId: idSchema,
  sectionId: idSchema,
  problemCodes: z
    .array(z.string().trim().regex(PROBLEM_CODE, "A problem code may contain only letters, digits, '-' and '_'."))
    .min(1, "Enter at least one problem code.")
    .max(50, "Add at most 50 problems at a time."),
});
export type AddPlanItemsInput = z.input<typeof addItemsSchema>;

export interface AddPlanItemsResult {
  added: string[];
  alreadyInPlan: string[];
  unavailable: string[];
  itemsTotal: number;
}

/**
 * Add published problems (by display code) to the end of a section.
 * Problems already in the plan are reported, not errors; unknown or
 * unpublished codes are reported as unavailable.
 */
export async function addPlanItems(input: AddPlanItemsInput): Promise<ActionResult<AddPlanItemsResult>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = addItemsSchema.parse(input);
    const codes = [...new Set(parsed.problemCodes.map((c) => c.toUpperCase()))];
    const out = await db.$transaction(async (tx) => {
      const plan = await lockPlan(tx, parsed.planId);
      const section = await tx.studyPlanSection.findUnique({ where: { id: parsed.sectionId }, select: { planId: true } });
      if (!section || section.planId !== plan.id) throw new NotFoundError("That section was not found.");
      const problems = await tx.problem.findMany({
        // Not a course-only problem: a sheet is not a course (December 2026).
        where: {
          displayCode: { in: codes, mode: "insensitive" },
          status: "PUBLISHED",
          liveVersionId: { not: null },
          visibility: { not: "COURSE" },
        },
        select: { id: true, displayCode: true },
      });
      const byCode = new Map(problems.map((p) => [p.displayCode.toUpperCase(), p]));
      const existing = await tx.studyPlanItem.findMany({
        where: { planId: plan.id, problemId: { in: problems.map((p) => p.id) } },
        select: { problemId: true },
      });
      const inPlan = new Set(existing.map((e) => e.problemId));
      const added: string[] = [];
      const alreadyInPlan: string[] = [];
      const unavailable: string[] = [];
      const last = await tx.studyPlanItem.findFirst({
        where: { sectionId: parsed.sectionId },
        orderBy: { sortOrder: "desc" },
        select: { sortOrder: true },
      });
      let next = (last?.sortOrder ?? -1) + 1;
      const rows: { planId: string; sectionId: string; problemId: string; sortOrder: number }[] = [];
      for (const code of codes) {
        const problem = byCode.get(code);
        if (!problem) unavailable.push(code);
        else if (inPlan.has(problem.id)) alreadyInPlan.push(problem.displayCode);
        else {
          rows.push({ planId: plan.id, sectionId: parsed.sectionId, problemId: problem.id, sortOrder: next++ });
          inPlan.add(problem.id);
          added.push(problem.displayCode);
        }
      }
      if (rows.length > 0) await tx.studyPlanItem.createMany({ data: rows });
      const { itemsTotal } = await recountStudyPlan(tx, plan.id);
      if (rows.length > 0) await touch(tx, plan.id, user.id);
      return { plan, result: { added, alreadyInPlan, unavailable, itemsTotal } };
    });
    if (out.result.added.length > 0) {
      await record(user.id, "plan.items.added", out.plan.id, {
        sectionId: parsed.sectionId,
        problemCodes: out.result.added,
        itemsTotal: out.result.itemsTotal,
      });
    }
    revalidatePlan(out.plan);
    return out.result;
  }, "addPlanItems");
}

const moveItemSchema = z.object({
  itemId: idSchema,
  sectionId: idSchema,
  position: z.coerce.number().int().min(0).max(10_000),
});
export type MovePlanItemInput = z.input<typeof moveItemSchema>;

/** Move an item to a section (possibly another one of the same plan) at a 0-based position. */
export async function movePlanItem(input: MovePlanItemInput): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = moveItemSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const item = await tx.studyPlanItem.findUnique({ where: { id: parsed.itemId }, select: { planId: true } });
      if (!item) throw new NotFoundError("That plan item was not found.");
      const locked = await lockPlan(tx, item.planId);
      const fresh = await tx.studyPlanItem.findUnique({
        where: { id: parsed.itemId },
        select: { planId: true, sectionId: true },
      });
      if (!fresh || fresh.planId !== locked.id) throw new NotFoundError("That plan item was not found.");
      const target = await tx.studyPlanSection.findUnique({ where: { id: parsed.sectionId }, select: { planId: true } });
      if (!target || target.planId !== locked.id) throw new NotFoundError("That section was not found.");

      const siblings = await tx.studyPlanItem.findMany({
        where: { sectionId: parsed.sectionId, id: { not: parsed.itemId } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      const order = siblings.map((s) => s.id);
      order.splice(Math.min(parsed.position, order.length), 0, parsed.itemId);
      for (const [i, id] of order.entries()) {
        await tx.studyPlanItem.update({
          where: { id },
          data: id === parsed.itemId ? { sectionId: parsed.sectionId, sortOrder: i } : { sortOrder: i },
        });
      }
      if (fresh.sectionId !== parsed.sectionId) await renumberItems(tx, fresh.sectionId);
      await touch(tx, locked.id, user.id);
      return locked;
    });
    await record(user.id, "plan.item.moved", plan.id, {
      itemId: parsed.itemId,
      sectionId: parsed.sectionId,
      position: parsed.position,
    });
    revalidatePlan(plan);
    return { id: parsed.itemId };
  }, "movePlanItem");
}

const removeItemSchema = z.object({ itemId: idSchema });
export type RemovePlanItemInput = z.input<typeof removeItemSchema>;

export async function removePlanItem(input: RemovePlanItemInput): Promise<ActionResult<{ itemsTotal: number }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = removeItemSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const item = await tx.studyPlanItem.findUnique({ where: { id: parsed.itemId }, select: { planId: true } });
      if (!item) throw new NotFoundError("That plan item was not found.");
      const plan = await lockPlan(tx, item.planId);
      const fresh = await tx.studyPlanItem.findUnique({
        where: { id: parsed.itemId },
        select: { planId: true, sectionId: true, problem: { select: { displayCode: true } } },
      });
      if (!fresh || fresh.planId !== plan.id) throw new NotFoundError("That plan item was not found.");
      await tx.studyPlanItem.delete({ where: { id: parsed.itemId } });
      await renumberItems(tx, fresh.sectionId);
      const { itemsTotal } = await recountStudyPlan(tx, plan.id);
      if (itemsTotal === 0 && plan.published) {
        await tx.studyPlan.update({ where: { id: plan.id }, data: { published: false } });
      }
      await touch(tx, plan.id, user.id);
      return { plan, itemsTotal, problemCode: fresh.problem.displayCode };
    });
    await record(user.id, "plan.item.removed", out.plan.id, {
      itemId: parsed.itemId,
      problemCode: out.problemCode,
      itemsTotal: out.itemsTotal,
    });
    revalidatePlan(out.plan);
    return { itemsTotal: out.itemsTotal };
  }, "removePlanItem");
}

// ── Enrolment ──────────────────────────────────────────────────────────

const modeSchema = z.object({ planId: idSchema, enrollmentMode: enrollmentModeSchema });
export type SetStudyPlanEnrollmentModeInput = z.input<typeof modeSchema>;

/**
 * Choose who enrols students on a sheet. Nobody's enrolment changes: going
 * to STAFF keeps the students who enrolled themselves (staff can remove
 * them), and going back to SELF keeps the students staff enrolled (they can
 * now leave on their own).
 */
export async function setStudyPlanEnrollmentMode(
  input: SetStudyPlanEnrollmentModeInput,
): Promise<ActionResult<{ enrollmentMode: "SELF" | "STAFF" }>> {
  return runAction(async () => {
    const { user } = await requireAdminScopeAction();
    const parsed = modeSchema.parse(input);
    const plan = await db.$transaction(async (tx) => {
      const locked = await lockPlan(tx, parsed.planId);
      if (locked.kind !== "SHEET" && parsed.enrollmentMode === "STAFF") {
        throw new ValidationError("Only a sheet can be enrolled by staff.");
      }
      if (locked.enrollmentMode === parsed.enrollmentMode) {
        throw new ValidationError(
          parsed.enrollmentMode === "STAFF" ? "Staff already enroll students in this sheet." : "Students already enroll themselves.",
        );
      }
      await tx.studyPlan.update({
        where: { id: locked.id },
        data: { enrollmentMode: parsed.enrollmentMode, updatedById: user.id },
      });
      return locked;
    });
    await record(user.id, "plan.enrollment_mode.changed", plan.id, {
      kind: plan.kind,
      slug: plan.slug,
      from: plan.enrollmentMode,
      to: parsed.enrollmentMode,
    });
    revalidatePlan(plan);
    return { enrollmentMode: parsed.enrollmentMode };
  }, "setStudyPlanEnrollmentMode");
}

const classSchema = z
  .object({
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

const enrollStudentsSchema = z.object({
  planId: idSchema,
  by: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("list"), identifiers: z.string().max(200_000) }),
    // Raw here, validated once by classSchema below (its transforms are not idempotent).
    z.object({
      kind: z.literal("class"),
      batchYear: z.union([z.string(), z.number()]),
      departmentCode: z.string(),
      section: z.string().optional(),
    }),
    z.object({ kind: z.literal("cohort"), cohortId: idSchema }),
  ]),
});
export type EnrollStudentsInPlanInput = z.input<typeof enrollStudentsSchema>;

export interface StudentsEnrolled {
  readonly enrolled: number;
  /** Already on the sheet; left as they were. */
  readonly already: number;
  /** Typed but matched nobody in the actor's scope (the "list" way only). */
  readonly notFound: readonly string[];
}

/**
 * Put students on a staff-enrolled sheet: pasted roll numbers or emails, a
 * whole class, or a named cohort -- in every case only the students in the
 * actor's AdminScope. A class or cohort is added once, as it is now; a
 * student who joins it later is not enrolled. Each new enrolment starts
 * with the student's progress already counted, exactly as a student's own
 * enrolment does, and an existing one is left alone.
 */
export async function enrollStudentsInPlan(input: EnrollStudentsInPlanInput): Promise<ActionResult<StudentsEnrolled>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = enrollStudentsSchema.parse(input);
    const by = parsed.by;

    let where: Prisma.UserWhereInput;
    let wanted: string[] = [];
    let cohortName = "";
    if (by.kind === "list") {
      wanted = parseMemberIdentifiers(by.identifiers);
      if (wanted.length === 0) throw new ValidationError("Enter at least one roll number or email.");
      if (wanted.length > MAX_MEMBERS_PER_ADD) throw new ValidationError(`Enroll at most ${MAX_MEMBERS_PER_ADD} students at a time.`);
      const emails = wanted.filter((w) => w.includes("@"));
      const rolls = wanted.filter((w) => !w.includes("@"));
      where = {
        OR: [
          ...(rolls.length > 0 ? [{ collegeId: { in: rolls, mode: "insensitive" as const } }] : []),
          ...(emails.length > 0 ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
        ],
      };
    } else if (by.kind === "class") {
      const cls = classSchema.parse(by);
      where = {
        status: { in: ["ACTIVE", "SOFT_RESTRICTED"] },
        ...(cls.batchYear === null ? {} : { batchYear: cls.batchYear }),
        ...(cls.departmentCode === null ? {} : { departmentCode: cls.departmentCode }),
        ...(cls.section === null ? {} : { section: cls.section }),
      };
    } else {
      const cohort = await db.namedCohort.findUnique({ where: { id: by.cohortId }, select: { id: true, name: true } });
      if (!cohort) throw new NotFoundError("That cohort was not found.");
      cohortName = cohort.name;
      where = { status: { in: ["ACTIVE", "SOFT_RESTRICTED"] }, namedCohortMemberships: { some: { cohortId: cohort.id } } };
    }

    const students = await listScopedStudents(scope, where, MAX_MEMBERS_PER_ADD + 1);
    if (by.kind !== "list" && students.length === 0) {
      throw new ValidationError(
        by.kind === "class" ? "No current student in your scope is in that class." : "No current student in your scope is in that cohort.",
      );
    }
    if (students.length > MAX_MEMBERS_PER_ADD) {
      throw new ValidationError(`That is more than ${MAX_MEMBERS_PER_ADD} students; enroll them a part at a time.`);
    }
    const matched = new Set(students.flatMap((s) => [s.collegeId.toLowerCase(), s.email.toLowerCase()]));
    const notFound = wanted.filter((w) => !matched.has(w.toLowerCase()));
    const ids: string[] = students.map((s) => s.scopedId);

    const out = await db.$transaction(async (tx) => {
      const plan = await lockPlan(tx, parsed.planId);
      if (plan.enrollmentMode !== "STAFF") {
        throw new ConflictError("Students enroll themselves in this sheet. Choose \"Staff enroll students\" first.");
      }
      if (ids.length === 0) return { plan, enrolled: 0 };
      // The same counting as a student's own enrolment (actions/plans.ts),
      // for many students in one statement. ON CONFLICT DO NOTHING keeps an
      // existing enrolment -- and its completedAt -- exactly as it was. The
      // ids are already in the scope; the join re-checks it in the statement.
      const rows = await tx.$queryRaw<Array<{ userId: string }>>`
        INSERT INTO "StudyPlanEnrollment" ("userId", "planId", "itemsTotal", "itemsDone", "enrolledAt", "completedAt")
        SELECT u.id, ${plan.id}, t.total, count(ups."userId")::int, now(),
          CASE WHEN t.total > 0 AND count(ups."userId") = t.total THEN now() END
        FROM unnest(${ids}::text[]) AS picked(id)
        JOIN "User" u ON u.id = picked.id AND ${scopedStudentSql(scope, "u")}
        CROSS JOIN (
          SELECT count(*)::int AS total
            FROM "StudyPlanItem" vi
            JOIN "StudyPlanSection" vs ON vs.id = vi."sectionId" AND NOT vs.hidden
           WHERE vi."planId" = ${plan.id}) t
        LEFT JOIN (
          SELECT si."problemId"
            FROM "StudyPlanItem" si
            JOIN "StudyPlanSection" ss ON ss.id = si."sectionId" AND NOT ss.hidden
           WHERE si."planId" = ${plan.id}) i ON true
        LEFT JOIN "UserProblemStatus" ups
          ON ups."problemId" = i."problemId" AND ups."userId" = u.id AND ups.status = 'SOLVED'
        GROUP BY u.id, t.total
        ON CONFLICT ("userId", "planId") DO NOTHING
        RETURNING "userId"`;
      return { plan, enrolled: rows.length };
    });

    await record(user.id, "plan.students.enrolled", out.plan.id, {
      kind: out.plan.kind,
      slug: out.plan.slug,
      by: by.kind,
      enrolled: out.enrolled,
      already: ids.length - out.enrolled,
      notFound: notFound.length,
      ...(by.kind === "cohort" ? { cohort: cohortName } : {}),
    });
    revalidatePlan(out.plan);
    return { enrolled: out.enrolled, already: ids.length - out.enrolled, notFound };
  }, "enrollStudentsInPlan");
}

const unenrollSchema = z.object({ planId: idSchema, userId: idSchema });
export type UnenrollStudentFromPlanInput = z.input<typeof unenrollSchema>;

/**
 * Take one in-scope student off a sheet. Their solved problems stay solved
 * (progress lives in UserProblemStatus), so enrolling them again restores
 * it. Allowed in either mode: on a self-enrolled sheet it is the same as the
 * student leaving.
 */
export async function unenrollStudentFromPlan(input: UnenrollStudentFromPlanInput): Promise<ActionResult<{ removed: boolean }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = unenrollSchema.parse(input);
    const student = await requireScopedStudent(scope, parsed.userId);
    const out = await db.$transaction(async (tx) => {
      const plan = await lockPlan(tx, parsed.planId);
      const removed = await tx.studyPlanEnrollment.deleteMany({
        where: { planId: plan.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
      });
      return { plan, removed: removed.count > 0 };
    });
    if (out.removed) {
      await audit({
        actorId: user.id,
        action: "plan.student.unenrolled",
        entityType: "StudyPlan",
        entityId: out.plan.id,
        targetUserId: student.scopedId,
        sensitivity: "NORMAL",
        metadata: { kind: out.plan.kind, slug: out.plan.slug },
        ipHash: await requestIpHash(),
      });
    }
    revalidatePlan(out.plan);
    return { removed: out.removed };
  }, "unenrollStudentFromPlan");
}
