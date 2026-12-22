"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { audit, auditMany } from "@/lib/audit";
import { db } from "@/lib/db";
import {
  publishImportWithoutReview,
  publishQuestion,
  publishSelectionWithoutReview,
  type PublishedQuestion,
} from "@/lib/aptitude/super-publish";
import { NotFoundError, runAction, type ActionResult } from "@/lib/errors";

/**
 * Publishing an aptitude question (Phase 7d) — the one act in the slice that
 * is SUPER_ADMIN's.
 *
 * In its own `super-` module for the reason Phase 6e split
 * `super-integrity.ts` out: the filename prefix is what carries the
 * sensitive-path rule and what makes the role obvious at a glance, and a
 * super-only export sitting among staff ones is a role nobody notices.
 *
 * It is bound to the existing `problems.lifecycle` capability rather than a
 * new one, because publishing is the act that makes a cohort scorable on a
 * question — exactly the class of act Phase 4 put behind SUPER_ADMIN.
 */

const schema = z
  .object({
    questionId: z.string().min(1).max(64),
    /** "Publish without review": waives the second reader, never a content rule. */
    skipReview: z.boolean().optional(),
  })
  .strict();

/**
 * Publishing — the act that makes a cohort scorable on this question.
 *
 * SUPER_ADMIN only, through the `problems.lifecycle` capability, which is
 * where Phase 4 put this class of act. By default the second reviewer is a
 * real requirement rather than a courtesy: the author cannot publish their own
 * question, because a worked explanation nobody else has read is a worked
 * explanation nobody has checked. `skipReview` ("Publish without review",
 * December 2026) is the explicit waiver, recorded as such in the audit log and
 * by a null reviewer on the question. The checks live in
 * `lib/aptitude/super-publish.ts`, shared with the bulk publish below.
 */
export async function publishAptitudeQuestion(input: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = schema.parse(input);
    const published = await publishQuestion(db, {
      actorId: actor.id,
      questionId: parsed.questionId,
      skipReview: parsed.skipReview === true,
      now: new Date(),
    });
    await audit(publishedAudit(actor.id, published));
    revalidatePath("/admin/aptitude");
    revalidatePath(`/admin/aptitude/${published.id}`);
    return { id: published.id };
  }, "publishAptitudeQuestion");
}

const importSchema = z
  .object({
    importId: z.string().min(1).max(64),
    /** The checkbox: "I have checked these questions myself". */
    confirm: z.literal(true),
  })
  .strict();

/**
 * Publish every unpublished question one import created or revised, without
 * a second reviewer (December 2026).
 *
 * For a file a super admin has checked as a whole: a 300-question upload is
 * otherwise 300 trips to a question page. Each question still passes the same
 * gate as one published by hand, and one that fails it stays a draft with its
 * reason — it never stops the rest, which is the import's own rule.
 */
export async function publishAptitudeImportWithoutReview(
  input: unknown,
): Promise<ActionResult<{ published: number; failed: Array<{ line: number; displayCode: string; message: string }> }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = importSchema.parse(input);
    const exists = await db.aptitudeImport.findUnique({ where: { id: parsed.importId }, select: { id: true } });
    if (!exists) throw new NotFoundError("That import was not found.");

    const { published, failed } = await publishImportWithoutReview(db, {
      actorId: actor.id,
      importId: parsed.importId,
      now: new Date(),
    });
    await auditMany(published.map((question) => publishedAudit(actor.id, question, parsed.importId)));
    revalidatePath("/admin/aptitude");
    revalidatePath(`/admin/aptitude/import/${parsed.importId}`);
    return { published: published.length, failed };
  }, "publishAptitudeImportWithoutReview");
}

const selectionSchema = z
  .object({
    /** A page of the bank list is 50 rows; 100 leaves room and still bounds the loop. */
    questionIds: z.array(z.string().min(1).max(64)).min(1).max(100),
    /** The checkbox: "I have checked these questions myself". */
    confirm: z.literal(true),
  })
  .strict();

/**
 * Publish the questions a super admin ticked on the bank list, without a
 * second reviewer (December 2026). The import page publishes a whole file;
 * this publishes a hand-picked set, under the same gate, question by
 * question, and reports every one that stayed a draft with its reason.
 */
export async function publishSelectedAptitudeQuestions(
  input: unknown,
): Promise<ActionResult<{ published: number; failed: Array<{ questionId: string; displayCode: string; message: string }> }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = selectionSchema.parse(input);
    const { published, failed } = await publishSelectionWithoutReview(db, {
      actorId: actor.id,
      questionIds: parsed.questionIds,
      now: new Date(),
    });
    await auditMany(published.map((question) => publishedAudit(actor.id, question)));
    revalidatePath("/admin/aptitude");
    for (const question of published) revalidatePath(`/admin/aptitude/${question.id}`);
    return { published: published.length, failed };
  }, "publishSelectedAptitudeQuestions");
}

function publishedAudit(actorId: string, question: PublishedQuestion, importId?: string) {
  return {
    actorId,
    action: "aptitude.question.published",
    entityType: "AptitudeQuestion",
    entityId: question.id,
    sensitivity: "SENSITIVE" as const,
    metadata: {
      displayCode: question.displayCode,
      topic: question.topic,
      authorId: question.authorId,
      reviewSkipped: question.reviewSkipped,
      ...(importId ? { importId } : {}),
      note: question.reviewSkipped
        ? "Published without review: nobody but the publisher read it. From this moment a cohort can be scored on it, and its wording, options and answer are frozen."
        : "From this moment a cohort can be scored on this question, and its wording, options and answer are frozen.",
    },
  };
}
