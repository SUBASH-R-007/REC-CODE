"use server";

import { z } from "zod";
import { TOPICS, type Topic } from "@recx/shared";
import type { BulkOutcome } from "@/lib/admin/bulk";
import { bulkIdsSchema, forEachRow } from "@/lib/admin/bulk-rows";
import { requireActionRole } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { runAction, type ActionResult } from "@/lib/errors";
import { PROBLEM_VISIBILITIES } from "@/lib/problems/visibility";
import { addCourseProblem } from "@/server/actions/admin-courses";
import { addPlanItems } from "@/server/actions/admin-plans";
import {
  approveVersion,
  publishProblemVersion,
  returnToDraft,
  setProblemLockdown,
  setProblemTopics,
  setProblemVisibility,
  startProblemValidation,
  submitForReview,
} from "@/server/actions/admin-problems";

/**
 * The bulk operations of /admin/problems (December 2026): one action per
 * thing an author may do to a single problem, for many ticked ones.
 *
 * Each runs the single-problem action per row (lib/admin/bulk-rows.ts), so
 * nothing here relaxes a rule: publishing without review still works only
 * for a problem never published before, nobody approves their own revision,
 * and every change is audited on its own problem. What this file adds is
 * finding each problem's open revision, which the list does not carry.
 */

const STAFF = ["ADMIN", "SUPER_ADMIN"] as const;
const targetId = z.string().trim().min(1).max(64);

interface OpenRevision {
  readonly versionId: string;
  readonly editSeq: number;
  readonly problemVersion: number;
}

/** Each problem's open (unfrozen) revision, newest first; absent when it has none. */
async function openRevisions(problemIds: readonly string[]): Promise<Map<string, OpenRevision>> {
  const problems = await db.problem.findMany({
    where: { id: { in: [...problemIds] } },
    select: {
      id: true,
      version: true,
      versions: { where: { frozenAt: null }, orderBy: { revision: "desc" }, take: 1, select: { id: true, editSeq: true } },
    },
  });
  const out = new Map<string, OpenRevision>();
  for (const p of problems) {
    const open = p.versions[0];
    if (open) out.set(p.id, { versionId: open.id, editSeq: open.editSeq, problemVersion: p.version });
  }
  return out;
}

const NO_OPEN_REVISION = "It has no open revision, so there is nothing to do.";

async function forEachOpenRevision(
  problemIds: readonly string[],
  act: (open: OpenRevision) => Promise<ActionResult<unknown>>,
): Promise<BulkOutcome> {
  const open = await openRevisions(problemIds);
  return forEachRow(problemIds, async (id) => {
    const revision = open.get(id);
    return revision ? act(revision) : { ok: false, error: NO_OPEN_REVISION };
  });
}

const publishSchema = z
  .object({
    problemIds: bulkIdsSchema,
    /** Waive the second admin's approval, for a problem never published before. */
    withoutReview: z.boolean(),
    /** Waive the validation blockers. */
    withoutValidation: z.boolean(),
    confirm: z.literal(true, { errorMap: () => ({ message: "Confirm that you have checked these problems first." }) }),
  })
  .strict();

export async function bulkPublishProblems(input: z.input<typeof publishSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = publishSchema.parse(input);
    return forEachOpenRevision(data.problemIds, (open) =>
      publishProblemVersion({
        versionId: open.versionId,
        expectedProblemVersion: open.problemVersion,
        ...(data.withoutValidation ? { skipValidation: true } : {}),
        ...(data.withoutReview ? { skipReview: true, attestOriginal: data.confirm } : {}),
      }),
    );
  }, "bulkPublishProblems");
}

const idsOnlySchema = z.object({ problemIds: bulkIdsSchema }).strict();

export async function bulkValidateProblems(input: z.input<typeof idsOnlySchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = idsOnlySchema.parse(input);
    return forEachOpenRevision(data.problemIds, (open) => startProblemValidation({ versionId: open.versionId }));
  }, "bulkValidateProblems");
}

const submitSchema = z
  .object({
    problemIds: bulkIdsSchema,
    attestOriginal: z.literal(true, { errorMap: () => ({ message: "Confirm that the content is originally authored first." }) }),
  })
  .strict();

export async function bulkSubmitProblems(input: z.input<typeof submitSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = submitSchema.parse(input);
    return forEachOpenRevision(data.problemIds, (open) =>
      submitForReview({ versionId: open.versionId, expectedEditSeq: open.editSeq, attestOriginal: data.attestOriginal }),
    );
  }, "bulkSubmitProblems");
}

const approveSchema = z.object({ problemIds: bulkIdsSchema, withoutValidation: z.boolean() }).strict();

export async function bulkApproveProblems(input: z.input<typeof approveSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = approveSchema.parse(input);
    return forEachOpenRevision(data.problemIds, (open) =>
      approveVersion({ versionId: open.versionId, ...(data.withoutValidation ? { skipValidation: true } : {}) }),
    );
  }, "bulkApproveProblems");
}

const returnSchema = z.object({ problemIds: bulkIdsSchema, comment: z.string().trim().min(5).max(1000) }).strict();

export async function bulkReturnProblems(input: z.input<typeof returnSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = returnSchema.parse(input);
    return forEachOpenRevision(data.problemIds, (open) => returnToDraft({ versionId: open.versionId, comment: data.comment }));
  }, "bulkReturnProblems");
}

const lockdownSchema = z.object({ problemIds: bulkIdsSchema, lockdown: z.enum(["NONE", "RESTRICTED", "SEB", "RECX"]) }).strict();

export async function bulkSetProblemLockdown(input: z.input<typeof lockdownSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = lockdownSchema.parse(input);
    return forEachRow(data.problemIds, (problemId) => setProblemLockdown({ problemId, lockdown: data.lockdown }));
  }, "bulkSetProblemLockdown");
}

const visibilitySchema = z.object({ problemIds: bulkIdsSchema, visibility: z.enum(PROBLEM_VISIBILITIES) }).strict();

export async function bulkSetProblemVisibility(input: z.input<typeof visibilitySchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = visibilitySchema.parse(input);
    return forEachRow(data.problemIds, (problemId) => setProblemVisibility({ problemId, visibility: data.visibility }));
  }, "bulkSetProblemVisibility");
}

const topicSchema = z.object({ problemIds: bulkIdsSchema, topic: z.enum(TOPICS), change: z.enum(["add", "remove"]) }).strict();

/** Add one topic to each problem, or take it off. A problem keeps between one and four topics. */
export async function bulkChangeProblemTopic(input: z.input<typeof topicSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = topicSchema.parse(input);
    const tags = await db.problemTag.findMany({
      where: { problemId: { in: data.problemIds } },
      select: { problemId: true, topic: true },
    });
    const topicsOf = new Map<string, Topic[]>();
    for (const t of tags) topicsOf.set(t.problemId, [...(topicsOf.get(t.problemId) ?? []), t.topic]);
    return forEachRow(data.problemIds, async (problemId) => {
      const now = topicsOf.get(problemId) ?? [];
      if (now.includes(data.topic) === (data.change === "add")) return { ok: true, data: null };
      const next = data.change === "add" ? [...now, data.topic] : now.filter((t) => t !== data.topic);
      if (next.length === 0) return { ok: false, error: "It is the problem's only topic. Add another first." };
      if (next.length > 4) return { ok: false, error: "It already has four topics, the most a problem may have." };
      return setProblemTopics({ problemId, topics: next });
    });
  }, "bulkChangeProblemTopic");
}

const courseSchema = z.object({ problemIds: bulkIdsSchema, topicId: targetId }).strict();

/** Add each problem to one topic of a course. */
export async function bulkAddProblemsToCourse(input: z.input<typeof courseSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = courseSchema.parse(input);
    const codes = await displayCodes(data.problemIds);
    return forEachRow(data.problemIds, async (id) => {
      const displayCode = codes.get(id);
      if (!displayCode) return { ok: false, error: "That problem was not found." };
      return addCourseProblem({ topicId: data.topicId, displayCode });
    });
  }, "bulkAddProblemsToCourse");
}

const sheetSchema = z.object({ problemIds: bulkIdsSchema, planId: targetId, sectionId: targetId }).strict();

/** Add the problems to one section of a sheet or a track. */
export async function bulkAddProblemsToPlan(input: z.input<typeof sheetSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = sheetSchema.parse(input);
    const codes = await displayCodes(data.problemIds);
    const result = await addPlanItems({ planId: data.planId, sectionId: data.sectionId, problemCodes: [...codes.values()] });
    // One statement for all of them: a refusal here is about the sheet, not a row.
    if (!result.ok) return { done: 0, failed: data.problemIds.map((id) => ({ id, message: result.error })) };
    const added = new Set(result.data.added.map((c) => c.toUpperCase()));
    const already = new Set(result.data.alreadyInPlan.map((c) => c.toUpperCase()));
    return forEachRow(data.problemIds, async (id) => {
      const code = codes.get(id)?.toUpperCase();
      if (code && added.has(code)) return { ok: true, data: null };
      if (code && already.has(code)) return { ok: false, error: "It is already there." };
      return { ok: false, error: "Only a published problem that is not course-only can be added." };
    });
  }, "bulkAddProblemsToPlan");
}

async function displayCodes(problemIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await db.problem.findMany({ where: { id: { in: [...problemIds] } }, select: { id: true, displayCode: true } });
  return new Map(rows.map((r) => [r.id, r.displayCode]));
}
