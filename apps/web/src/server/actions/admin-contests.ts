"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { canFreeze, FREEZE_MIN_DURATION_MINUTES } from "@recx/shared";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireActionRole } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";

/**
 * Contest authoring, staff only (capability "contests.manage").
 *
 * The rules the database also enforces (migration 20261019120000) are
 * checked here too, so a mistake is a readable message rather than a
 * constraint violation: the window, the 90-minute freeze rule, a frozen
 * problem version, and a published contest's fixed window.
 *
 * AdminScope: a COHORT contest must name a cohort the author can see. A
 * PUBLIC contest is the whole college, so only a SUPER_ADMIN may create one
 * — an ADMIN scoped to one department must not address everybody.
 */

const CONTEST_KINDS = ["ICPC", "SUBTASK"] as const;

/**
 * These actions are called from forms, so the declared INPUT is what a form
 * posts: strings. `z.coerce.date()` would accept a string at runtime but
 * types its input as Date, which makes every caller cast — so the parsing is
 * explicit instead, and an unparseable value gets a readable message.
 */
const dateFromInput = (field: string) =>
  z
    .string()
    .trim()
    .min(1, `Give the contest a ${field}.`)
    .transform((value, ctx) => {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `That ${field} is not a date and time.` });
        return z.NEVER;
      }
      return date;
    });

const intFromInput = (options: { min: number; max: number; label: string }) =>
  z
    .union([z.string().trim(), z.number()])
    .transform((value, ctx) => {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${options.label} must be a whole number.` });
        return z.NEVER;
      }
      if (n < options.min || n > options.max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} must be between ${options.min} and ${options.max}.`,
        });
        return z.NEVER;
      }
      return n;
    });

const createSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lower-case words joined by hyphens, e.g. div2-round-7.")
      .max(80),
    title: z.string().trim().min(1, "Give the contest a title.").max(120),
    rules: z.string().trim().min(1, "Write the rules students see before they start.").max(20_000),
    kind: z.enum(CONTEST_KINDS),
    startsAt: dateFromInput("start"),
    endsAt: dateFromInput("end"),
    freezeMinutes: intFromInput({ min: 0, max: 600, label: "The freeze" }),
    isRated: z.boolean(),
    visibility: z.enum(["PUBLIC", "COHORT"]),
    audienceBatchYear: intFromInput({ min: 2000, max: 2100, label: "The batch" }).nullable().optional(),
    audienceDepartmentCode: z.string().trim().max(16).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endsAt <= value.startsAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["endsAt"], message: "The contest must end after it starts." });
      return;
    }
    const window = { startsAt: value.startsAt, endsAt: value.endsAt, freezeMinutes: value.freezeMinutes };
    if (value.freezeMinutes > 0 && !canFreeze(window)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["freezeMinutes"],
        message: `A freeze needs a contest of at least ${FREEZE_MIN_DURATION_MINUTES} minutes, and must be shorter than the contest. Use 0 for no freeze.`,
      });
    }
  });
export type CreateContestInput = z.input<typeof createSchema>;

/** A college-wide contest is a super-admin's; a cohort one must name its cohort. */
function assertAudience(
  role: string,
  contest: { visibility: "PUBLIC" | "COHORT"; audienceBatchYear?: number | null; audienceDepartmentCode?: string | null },
) {
  if (contest.visibility === "PUBLIC" && role !== "SUPER_ADMIN") {
    throw new ValidationError("Only a super-admin can run a college-wide contest. Choose a cohort, or ask a super-admin.");
  }
  if (contest.visibility === "COHORT" && !contest.audienceBatchYear && !contest.audienceDepartmentCode) {
    throw new ValidationError("A cohort contest needs a batch, a department, or both.");
  }
}

export async function createContest(input: CreateContestInput): Promise<ActionResult<{ id: string; slug: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const parsed = createSchema.parse(input);
    assertAudience(actor.role, parsed);

    const existing = await db.contest.findUnique({ where: { slug: parsed.slug }, select: { id: true } });
    if (existing) throw new ConflictError("A contest already uses that address.");

    const contest = await db.contest.create({
      data: {
        slug: parsed.slug,
        title: parsed.title,
        rules: parsed.rules,
        kind: parsed.kind,
        status: "DRAFT",
        visibility: parsed.visibility,
        startsAt: parsed.startsAt,
        endsAt: parsed.endsAt,
        freezeMinutes: parsed.freezeMinutes,
        isRated: parsed.isRated,
        audienceBatchYear: parsed.visibility === "COHORT" ? (parsed.audienceBatchYear ?? null) : null,
        audienceDepartmentCode: parsed.visibility === "COHORT" ? (parsed.audienceDepartmentCode ?? null) : null,
        createdById: actor.id,
      },
      select: { id: true, slug: true },
    });

    await audit({
      actorId: actor.id,
      action: "contest.created",
      entityType: "Contest",
      entityId: contest.id,
      sensitivity: "SENSITIVE",
      metadata: { slug: contest.slug, kind: parsed.kind, rated: String(parsed.isRated) },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/admin/contests");
    return contest;
  }, "createContest");
}

const updateSchema = z.object({ contestId: z.string().trim().min(1).max(64), contest: createSchema }).strict();

/**
 * Change a DRAFT contest: anything on it, its window included (December
 * 2026). Once published the window, kind and rating are fixed -- the
 * database refuses too -- so a published contest is not edited here.
 */
export async function updateContest(input: z.input<typeof updateSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const { contestId, contest: next } = updateSchema.parse(input);
    const current = await db.contest.findUnique({
      where: { id: contestId },
      select: { id: true, status: true, visibility: true, audienceBatchYear: true, audienceDepartmentCode: true },
    });
    if (!current) throw new NotFoundError("That contest was not found.");
    // Both as it was and as it would be: an ADMIN does not take over a college-wide one either.
    assertAudience(actor.role, current);
    assertAudience(actor.role, next);
    const taken = await db.contest.findFirst({ where: { slug: next.slug, id: { not: contestId } }, select: { id: true } });
    if (taken) throw new ConflictError("A contest already uses that address.");

    // Conditional on DRAFT in the statement itself: a publish may have landed since the read.
    const updated = await db.contest.updateMany({
      where: { id: contestId, status: "DRAFT" },
      data: {
        slug: next.slug,
        title: next.title,
        rules: next.rules,
        kind: next.kind,
        visibility: next.visibility,
        startsAt: next.startsAt,
        endsAt: next.endsAt,
        freezeMinutes: next.freezeMinutes,
        isRated: next.isRated,
        audienceBatchYear: next.visibility === "COHORT" ? (next.audienceBatchYear ?? null) : null,
        audienceDepartmentCode: next.visibility === "COHORT" ? (next.audienceDepartmentCode ?? null) : null,
      },
    });
    if (updated.count === 0) throw new ConflictError("Only a draft contest can be changed. Duplicate this one instead.");
    await audit({
      actorId: actor.id,
      action: "contest.updated",
      entityType: "Contest",
      entityId: contestId,
      sensitivity: "SENSITIVE",
      metadata: { slug: next.slug, startsAt: next.startsAt.toISOString(), endsAt: next.endsAt.toISOString() },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/admin/contests");
    revalidatePath(`/admin/contests/${contestId}`);
    return { id: contestId };
  }, "updateContest");
}

const contestIdSchema = z.object({ contestId: z.string().trim().min(1).max(64) }).strict();
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Copy a contest and its pinned problems into a new draft. A window that has
 * passed is moved to this time tomorrow, keeping its length.
 */
export async function duplicateContest(input: z.input<typeof contestIdSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const { contestId } = contestIdSchema.parse(input);
    const source = await db.contest.findUnique({
      where: { id: contestId },
      select: {
        slug: true,
        title: true,
        rules: true,
        kind: true,
        visibility: true,
        startsAt: true,
        endsAt: true,
        freezeMinutes: true,
        isRated: true,
        audienceBatchYear: true,
        audienceDepartmentCode: true,
        problems: { select: { problemVersionId: true, index: true, points: true } },
      },
    });
    if (!source) throw new NotFoundError("That contest was not found.");
    assertAudience(actor.role, source);
    const { problems, ...rest } = source;
    const startsAt = source.startsAt.getTime() > Date.now() ? source.startsAt : new Date(Date.now() + DAY_MS);
    const created = await db.contest.create({
      data: {
        ...rest,
        slug: `${source.slug.slice(0, 66).replace(/-+$/, "")}-copy-${randomBytes(3).toString("hex")}`,
        title: `Copy of ${source.title}`.slice(0, 120),
        status: "DRAFT",
        startsAt,
        endsAt: new Date(startsAt.getTime() + (source.endsAt.getTime() - source.startsAt.getTime())),
        createdById: actor.id,
        problems: { create: problems },
      },
      select: { id: true, slug: true },
    });
    await audit({
      actorId: actor.id,
      action: "contest.created",
      entityType: "Contest",
      entityId: created.id,
      sensitivity: "SENSITIVE",
      metadata: { slug: created.slug, copiedFrom: source.slug, problems: String(problems.length) },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/admin/contests");
    return { id: created.id };
  }, "duplicateContest");
}

/** Delete a contest that was never published. A published one is part of students' records and stays. */
export async function deleteDraftContest(input: z.input<typeof contestIdSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const { contestId } = contestIdSchema.parse(input);
    const contest = await db.contest.findUnique({
      where: { id: contestId },
      select: { slug: true, title: true, visibility: true, audienceBatchYear: true, audienceDepartmentCode: true },
    });
    if (!contest) throw new NotFoundError("That contest was not found.");
    assertAudience(actor.role, contest);
    const deleted = await db.contest.deleteMany({ where: { id: contestId, status: "DRAFT" } });
    if (deleted.count === 0) throw new ConflictError("Only a draft contest can be deleted.");
    await audit({
      actorId: actor.id,
      action: "contest.deleted",
      entityType: "Contest",
      entityId: contestId,
      sensitivity: "SENSITIVE",
      metadata: { slug: contest.slug, title: contest.title },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/admin/contests");
    return { deleted: true as const };
  }, "deleteDraftContest");
}

/**
 * End a contest before its time (December 2026).
 *
 * A running contest ends at this moment: answers already sent still count,
 * later ones are ordinary practice, and the standings stand. One that has
 * not started is cancelled, so students no longer see it. Neither can be
 * undone -- duplicating the contest is how it is run again.
 */
export async function closeContest(
  input: z.input<typeof contestIdSchema>,
): Promise<ActionResult<{ slug: string; cancelled: boolean }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const { contestId } = contestIdSchema.parse(input);

    const closed = await db.$transaction(async (tx) => {
      // Locked, so two staff closing it at once cannot both end it.
      await tx.$queryRaw`SELECT "id" FROM "Contest" WHERE "id" = ${contestId} FOR UPDATE`;
      const contest = await tx.contest.findUnique({
        where: { id: contestId },
        select: {
          slug: true,
          status: true,
          startsAt: true,
          endsAt: true,
          freezeMinutes: true,
          visibility: true,
          audienceBatchYear: true,
          audienceDepartmentCode: true,
        },
      });
      if (!contest) throw new NotFoundError("That contest was not found.");
      assertAudience(actor.role, contest);
      if (contest.status === "DRAFT") throw new ConflictError("This contest is still a draft. Delete it instead.");
      if (contest.status === "CANCELLED") throw new ConflictError("That contest is already closed.");
      const now = new Date();
      if (contest.endsAt <= now) throw new ConflictError("That contest is already over.");

      const cancelled = now <= contest.startsAt;
      // A freeze has to fit the contest; a shortened one may no longer hold it.
      const window = { startsAt: contest.startsAt, endsAt: now, freezeMinutes: contest.freezeMinutes };
      await tx.contest.update({
        where: { id: contestId },
        data: cancelled
          ? { status: "CANCELLED", closedAt: now }
          : { endsAt: now, closedAt: now, ...(canFreeze(window) ? {} : { freezeMinutes: 0 }) },
      });
      return { slug: contest.slug, cancelled, announcedEnd: contest.endsAt };
    });

    await audit({
      actorId: actor.id,
      action: "contest.closed",
      entityType: "Contest",
      entityId: contestId,
      sensitivity: "SENSITIVE",
      metadata: { slug: closed.slug, cancelled: String(closed.cancelled), announcedEnd: closed.announcedEnd.toISOString() },
      ipHash: await requestIpHash(),
    });
    revalidateContest(contestId, closed.slug);
    return { slug: closed.slug, cancelled: closed.cancelled };
  }, "closeContest");
}

const archiveSchema = z.object({ contestId: z.string().trim().min(1).max(64), archived: z.boolean() }).strict();

/** Put a contest that is over away, or bring it back. Its results and records are not touched. */
export async function setContestArchived(input: z.input<typeof archiveSchema>): Promise<ActionResult<{ archived: boolean }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const { contestId, archived } = archiveSchema.parse(input);
    const contest = await db.contest.findUnique({
      where: { id: contestId },
      select: {
        slug: true,
        status: true,
        endsAt: true,
        visibility: true,
        audienceBatchYear: true,
        audienceDepartmentCode: true,
      },
    });
    if (!contest) throw new NotFoundError("That contest was not found.");
    assertAudience(actor.role, contest);
    const now = new Date();
    if (archived && contest.status === "DRAFT") throw new ConflictError("This contest is still a draft. Delete it instead.");
    if (archived && contest.status !== "CANCELLED" && contest.endsAt > now) {
      throw new ConflictError("Close this contest first, or wait for it to end.");
    }
    const updated = await db.contest.updateMany({
      where: { id: contestId, archivedAt: archived ? null : { not: null } },
      data: { archivedAt: archived ? now : null },
    });
    if (updated.count === 0) {
      throw new ConflictError(archived ? "That contest is already archived." : "That contest is not archived.");
    }
    await audit({
      actorId: actor.id,
      action: archived ? "contest.archived" : "contest.unarchived",
      entityType: "Contest",
      entityId: contestId,
      sensitivity: "SENSITIVE",
      metadata: { slug: contest.slug },
      ipHash: await requestIpHash(),
    });
    revalidateContest(contestId, contest.slug);
    return { archived };
  }, "setContestArchived");
}

function revalidateContest(contestId: string, slug: string) {
  revalidatePath("/admin/contests");
  revalidatePath(`/admin/contests/${contestId}`);
  revalidatePath("/contests");
  revalidatePath(`/contests/${slug}`);
}

const addProblemSchema = z.object({
  contestId: z.string().trim().min(1),
  /** The problem's slug; its LIVE frozen version is pinned at this moment. */
  problemSlug: z.string().trim().min(1),
  index: z
    .string()
    .trim()
    .regex(/^[A-Z]{1,2}$/, "Use a letter, e.g. A or AB."),
  points: intFromInput({ min: 1, max: 10_000, label: "Points" }),
});
export type AddContestProblemInput = z.input<typeof addProblemSchema>;

/**
 * Pin a problem into a contest.
 *
 * The version pinned is the problem's live version AT THIS MOMENT, and it is
 * stored by id — never as a pointer. A later revision of the problem does
 * not change what this contest asks, which is the whole point of §4a, and
 * the ContestProblem_frozen_version trigger refuses an unfrozen one.
 *
 * A SQL problem is refused, and the sentence is said here rather than left
 * to the trigger (Phase 12q.3): since a contest submission goes to the
 * CONTEST lane, and that lane is served only by nodes with fresh
 * calibration, which the SQL engine has none of, a SQL question in a
 * running contest would queue a submission no node could ever claim — a
 * student watching a spinner for ever. Put it in practice instead.
 */
export async function addContestProblem(
  input: AddContestProblemInput,
): Promise<ActionResult<{ id: string; index: string; revision: number }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const parsed = addProblemSchema.parse(input);

    const contest = await db.contest.findUnique({
      where: { id: parsed.contestId },
      select: { id: true, slug: true, status: true },
    });
    if (!contest) throw new NotFoundError("That contest was not found.");
    if (contest.status !== "DRAFT") {
      throw new ValidationError("A published contest's problem set is fixed. Create another contest instead.");
    }

    const problem = await db.problem.findUnique({
      where: { slug: parsed.problemSlug },
      select: {
        id: true,
        liveVersionId: true,
        liveVersion: { select: { id: true, revision: true, frozenAt: true, ioMode: true } },
      },
    });
    if (!problem) throw new NotFoundError("No problem with that address.");
    if (!problem.liveVersion || problem.liveVersion.frozenAt === null) {
      throw new ValidationError("That problem is not published yet, so there is no frozen revision to pin.");
    }
    if (problem.liveVersion.ioMode === "SQL") {
      throw new ValidationError(
        "A SQL problem is not set in a contest yet: a contest answer is judged on the contest lane, which only a " +
          "calibrated node may serve, and the SQL engine has no calibration benchmark. Put it in practice instead.",
      );
    }

    try {
      const row = await db.contestProblem.create({
        data: {
          contestId: contest.id,
          problemVersionId: problem.liveVersion.id,
          index: parsed.index,
          points: parsed.points,
        },
        select: { id: true, index: true },
      });
      await audit({
        actorId: actor.id,
        action: "contest.problem_added",
        entityType: "Contest",
        entityId: contest.id,
        sensitivity: "SENSITIVE",
        metadata: {
          index: row.index,
          problem: parsed.problemSlug,
          revision: String(problem.liveVersion.revision),
        },
        ipHash: await requestIpHash(),
      });
      revalidatePath(`/admin/contests/${contest.id}`);
      return { ...row, revision: problem.liveVersion.revision };
    } catch {
      throw new ConflictError("That letter is taken, or that problem is already in this contest.");
    }
  }, "addContestProblem");
}

const removeProblemSchema = z.object({ contestProblemId: z.string().trim().min(1) });
export type RemoveContestProblemInput = z.input<typeof removeProblemSchema>;

export async function removeContestProblem(input: RemoveContestProblemInput): Promise<ActionResult<{ index: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const parsed = removeProblemSchema.parse(input);

    const row = await db.contestProblem.findUnique({
      where: { id: parsed.contestProblemId },
      select: { id: true, index: true, contest: { select: { id: true, status: true } } },
    });
    if (!row) throw new NotFoundError("That contest problem was not found.");
    if (row.contest.status !== "DRAFT") {
      throw new ValidationError("A published contest's problem set is fixed.");
    }

    await db.contestProblem.delete({ where: { id: row.id } });
    await audit({
      actorId: actor.id,
      action: "contest.problem_removed",
      entityType: "Contest",
      entityId: row.contest.id,
      sensitivity: "SENSITIVE",
      metadata: { index: row.index },
      ipHash: await requestIpHash(),
    });
    revalidatePath(`/admin/contests/${row.contest.id}`);
    return { index: row.index };
  }, "removeContestProblem");
}

const publishSchema = z.object({ contestId: z.string().trim().min(1) });
export type PublishContestInput = z.input<typeof publishSchema>;

/**
 * Publish a draft: students can see it and register, and the window becomes
 * fixed (the Contest_rating_once trigger refuses a later change to startsAt,
 * endsAt, kind or isRated once the contest leaves DRAFT).
 */
export async function publishContest(input: PublishContestInput): Promise<ActionResult<{ slug: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    const parsed = publishSchema.parse(input);

    const contest = await db.contest.findUnique({
      where: { id: parsed.contestId },
      select: { id: true, slug: true, status: true, endsAt: true, _count: { select: { problems: true } } },
    });
    if (!contest) throw new NotFoundError("That contest was not found.");
    if (contest.status !== "DRAFT") throw new ConflictError("That contest is already published.");
    if (contest._count.problems === 0) {
      throw new ValidationError("Add at least one problem before publishing.");
    }
    if (contest.endsAt <= new Date()) {
      throw new ValidationError("That contest's window has already passed. Change the window first.");
    }

    await db.contest.update({ where: { id: contest.id }, data: { status: "PUBLISHED" } });
    await audit({
      actorId: actor.id,
      action: "contest.published",
      entityType: "Contest",
      entityId: contest.id,
      sensitivity: "SENSITIVE",
      metadata: { slug: contest.slug, problems: String(contest._count.problems) },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/admin/contests");
    revalidatePath("/contests");
    return { slug: contest.slug };
  }, "publishContest");
}
