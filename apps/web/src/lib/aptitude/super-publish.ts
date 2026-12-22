import "server-only";
import type { Db, DbTx } from "@recx/db";
import { aptitudePublishSchema } from "@recx/shared";
import { NotFoundError, ValidationError } from "@/lib/errors";

/**
 * Publishing an aptitude question: the checks, in one place (December 2026).
 *
 * The publish action and "publish this import without review" both come
 * here, so a question published in bulk passes exactly the gate a question
 * published by hand does. The caller is SUPER_ADMIN (`problems.lifecycle`);
 * this module does not check roles and does not audit, because it takes a
 * client — which is what lets a test publish inside a transaction it then
 * rolls back. A published question can never be deleted, so that is the only
 * way to test a success without leaving one behind.
 *
 * REVIEW. By default the author cannot publish their own question: a worked
 * explanation nobody else has read is one nobody has checked. `skipReview` is
 * the explicit waiver — "Publish without review", the aptitude twin of a
 * problem's "Publish now" — and it is never the default. A question published
 * that way records no reviewer (`reviewedById` null), so the bank can always
 * say which questions nobody else read. It waives the second reader only:
 * every content rule (the worked explanation, the answer key, a passage's two
 * questions) still applies.
 */

type Client = Db | DbTx;

export interface PublishedQuestion {
  readonly id: string;
  readonly displayCode: string;
  readonly topic: string;
  readonly authorId: string | null;
  readonly reviewSkipped: boolean;
}

export async function publishQuestion(
  client: Client,
  args: { readonly actorId: string; readonly questionId: string; readonly skipReview: boolean; readonly now: Date },
): Promise<PublishedQuestion> {
  const current = await client.aptitudeQuestion.findUnique({
    where: { id: args.questionId },
    select: {
      id: true,
      status: true,
      displayCode: true,
      authorId: true,
      kind: true,
      area: true,
      topic: true,
      difficulty: true,
      stem: true,
      options: true,
      correctOptionIndexes: true,
      numericAnswer: true,
      numericTolerance: true,
      numericUnit: true,
      explanation: true,
      expectedSeconds: true,
      origin: true,
      sourceBatch: true,
      passageId: true,
    },
  });
  if (!current) throw new NotFoundError("That question was not found.");
  if (current.status === "PUBLISHED") throw new ValidationError("That question is already published.");
  if (current.status === "RETIRED") {
    throw new ValidationError("A retired question is never re-published. Add a new question instead.");
  }
  if (!args.skipReview && current.authorId !== null && current.authorId === args.actorId) {
    throw new ValidationError(
      "A question needs a second pair of eyes before it can be published. A worked explanation nobody else has read is a worked explanation nobody has checked. A super admin can choose Publish without review instead.",
    );
  }

  // The publish schema, which is where the worked explanation becomes
  // mandatory. The CHECK says the same thing; this says it in a sentence.
  const ready = aptitudePublishSchema.safeParse({
    kind: current.kind,
    area: current.area,
    topic: current.topic,
    difficulty: current.difficulty,
    stem: current.stem,
    options: current.options,
    correctOptionIndexes: current.correctOptionIndexes,
    numericAnswer: current.numericAnswer === null ? null : Number(current.numericAnswer),
    numericTolerance: current.numericTolerance === null ? null : Number(current.numericTolerance),
    numericUnit: current.numericUnit,
    explanation: current.explanation,
    expectedSeconds: current.expectedSeconds,
    origin: current.origin,
    sourceBatch: current.sourceBatch,
    passageId: current.passageId,
  });
  if (!ready.success) {
    throw new ValidationError(ready.error.issues.map((issue) => issue.message).join(" "));
  }

  /**
   * A passage needs at least two questions, held here because the rule is
   * about a GROUP and no single row's CHECK can see one (SPEC §5: "one
   * shared passage, N questions").
   */
  if (current.passageId !== null) {
    const siblings = await client.aptitudeQuestion.count({ where: { passageId: current.passageId } });
    if (siblings < 2) {
      throw new ValidationError(
        "This passage has only one question. A passage with one question is a stem with extra steps — add another question to the passage, or make this a single-choice question.",
      );
    }
  }

  // Waiving review is only a waiver when there was a review to waive: a
  // super admin publishing somebody else's question IS its second reader.
  const reviewSkipped = args.skipReview && (current.authorId === null || current.authorId === args.actorId);
  await client.aptitudeQuestion.update({
    where: { id: current.id },
    data: { status: "PUBLISHED", publishedAt: args.now, reviewedById: reviewSkipped ? null : args.actorId },
  });
  return {
    id: current.id,
    displayCode: current.displayCode,
    topic: current.topic,
    authorId: current.authorId,
    reviewSkipped,
  };
}

/** The questions one import created or revised that are not yet published. */
export async function unpublishedFromImport(client: Client, importId: string) {
  const rows = await client.aptitudeImportRow.findMany({
    where: { importId, status: { in: ["CREATED", "NEW_REVISION"] }, questionId: { not: null } },
    orderBy: { line: "asc" },
    select: { line: true, questionId: true },
  });
  const ids = [...new Set(rows.map((row) => row.questionId!))];
  const pending = await client.aptitudeQuestion.findMany({
    where: { id: { in: ids }, status: { in: ["DRAFT", "IN_REVIEW"] } },
    select: { id: true, displayCode: true },
  });
  const byId = new Map(pending.map((question) => [question.id, question.displayCode]));
  return rows
    .filter((row) => byId.has(row.questionId!))
    .map((row) => ({ line: row.line, questionId: row.questionId!, displayCode: byId.get(row.questionId!)! }));
}

export interface ImportPublishOutcome {
  readonly published: PublishedQuestion[];
  readonly failed: Array<{ line: number; displayCode: string; message: string }>;
}

/**
 * Publish, without review, every question one import left unpublished. One
 * that fails the gate stays a draft with its reason and never stops the rest.
 * The failures caught are the gate's own (thrown before anything is written),
 * so the client is still usable after one.
 */
export async function publishImportWithoutReview(
  client: Client,
  args: { readonly actorId: string; readonly importId: string; readonly now: Date },
): Promise<ImportPublishOutcome> {
  const published: PublishedQuestion[] = [];
  const failed: Array<{ line: number; displayCode: string; message: string }> = [];
  for (const row of await unpublishedFromImport(client, args.importId)) {
    try {
      published.push(
        await publishQuestion(client, { actorId: args.actorId, questionId: row.questionId, skipReview: true, now: args.now }),
      );
    } catch (error) {
      if (!(error instanceof ValidationError || error instanceof NotFoundError)) throw error;
      failed.push({ line: row.line, displayCode: row.displayCode, message: error.message });
    }
  }
  return { published, failed };
}

export interface SelectionPublishOutcome {
  readonly published: PublishedQuestion[];
  readonly failed: Array<{ questionId: string; displayCode: string; message: string }>;
}

/**
 * Publish, without review, the questions a super admin ticked on the bank
 * list (December 2026). Same rules as the import's bulk publish: each one
 * passes the gate a question published by hand does, and one that fails it
 * stays where it was, with its reason, without stopping the rest. A ticked
 * question that is already published or retired is reported, not an error,
 * because two tabs can race to the same row.
 */
export async function publishSelectionWithoutReview(
  client: Client,
  args: { readonly actorId: string; readonly questionIds: readonly string[]; readonly now: Date },
): Promise<SelectionPublishOutcome> {
  const ids = [...new Set(args.questionIds)];
  const codes = new Map(
    (
      await client.aptitudeQuestion.findMany({ where: { id: { in: ids } }, select: { id: true, displayCode: true } })
    ).map((row) => [row.id, row.displayCode]),
  );
  const published: PublishedQuestion[] = [];
  const failed: Array<{ questionId: string; displayCode: string; message: string }> = [];
  for (const questionId of ids) {
    try {
      published.push(await publishQuestion(client, { actorId: args.actorId, questionId, skipReview: true, now: args.now }));
    } catch (error) {
      if (!(error instanceof ValidationError || error instanceof NotFoundError)) throw error;
      failed.push({ questionId, displayCode: codes.get(questionId) ?? questionId, message: error.message });
    }
  }
  return { published, failed };
}
