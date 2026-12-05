import "server-only";
import { unstable_noStore as noStore } from "next/cache";
import {
  markCoding,
  markMcq,
  normalisePaperLanguages,
  paperLanguageViews,
  parseAttemptLayout,
  questionLanguages,
  settleHandIn,
  type CodingOutcome,
  type McqOutcome,
  type PaperLanguageView,
  type QuestionModeration,
  type Verdict,
} from "@recx/shared";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { requestIpHash } from "@/lib/ip";
import { scopedStudentWhere, type StudentScope } from "@/lib/auth/scope-where";

/**
 * One candidate's answer script (Phase 13h.1).
 *
 * The gap this fills: `/admin/assessments/[id]/results` has shown what a
 * paper came to since 12y, and `.../[attemptId]` everything that was
 * WATCHED during the sitting since 12y.4 — and nothing anywhere in the
 * product showed what the candidate actually wrote. An examiner could read
 * that a question was answered wrong, that a judge failed on it, or that
 * "the answer recorded was not one of the options shown", and had no way to
 * look at the answer. The results page's own advice for that last case is
 * "correct the paper", which is not something anybody can do without
 * seeing what happened.
 *
 * So this is the marked paper: for each question in the candidate's own
 * numbering, what they were asked, what they answered, and what it earned.
 *
 * Three decisions in it, none of them defaults:
 *
 *   - **The marked script only once the sitting is over.** A paper still
 *     being sat has no marks, so `answers` stays empty until it ends.
 *     VOIDED is included: a voided sitting is precisely one a human has to
 *     be able to look at.
 *   - **The code as it is written, while it is written** (trial-run fix,
 *     December 2026). Staff asked to see each candidate's code and every
 *     "Submit code" verdict as they land, not after the hand-in, so that
 *     nothing a candidate wrote depends on the hand-in arriving. `history`
 *     carries it: the newest code per question, every check with its
 *     verdict, and the run/save/check history -- for a live sitting and a
 *     finished one alike. It is the same audited, scoped page; the only
 *     staff who reach it are the ones who may see this candidate's marks.
 *   - **The candidate's numbering, not the author's.** The palette a
 *     candidate worked through is the coding questions in the order their
 *     layout shuffled them, then the multiple-choice questions in the
 *     paper's order (`exam-session.tsx`). An examiner discussing "question
 *     three" with a candidate has to mean the same question they do, so
 *     the script is built in that order and also carries the authored
 *     position, which is the one the results table's statistics use.
 *   - **Every read is audited before it happens.** A script is the most
 *     revealing staff read in the product, so one `AuditLog` row at
 *     SENSITIVE with the candidate as `targetUserId` goes in BEFORE the
 *     rows are fetched — the order matters, because a log written
 *     afterwards is missing exactly the reads that failed.
 *
 * On reading `submissionSource`: `tests/repo/admin-scope.test.ts` R5 keeps
 * every other piece of admin code out of it, and that is right — a
 * student's practice code is theirs. An exam answer handed in for marks is
 * a different object: it is the script, and an examiner who may award the
 * marks may read what they are awarding them for. The exemption is named in
 * the fence with an exact count, so this stays the only place it can
 * happen, and it is reached only for a finished sitting of an in-scope
 * candidate, after the audit row.
 */

export interface ScriptOption {
  readonly text: string;
  /** The candidate picked this one. */
  readonly chosen: boolean;
  /** The author's answer. */
  readonly correct: boolean;
}

export interface ScriptMcq {
  readonly kind: "mcq";
  /** The candidate's own numbering, shared with their palette. */
  readonly position: number;
  /** The author's numbering, which the results statistics use. */
  readonly sourcePosition: number;
  readonly stem: string;
  /** In the order THIS candidate was shown them. */
  readonly options: readonly ScriptOption[];
  readonly outcome: McqOutcome;
  readonly points: number;
  readonly maxPoints: number;
  readonly explanation: string | null;
  /** Phase 13i: decided after the paper, with the reason staff wrote. */
  readonly moderation: QuestionModeration;
  readonly moderationReason: string | null;
}

export interface ScriptCoding {
  readonly kind: "coding";
  readonly position: number;
  readonly sourcePosition: number;
  readonly title: string;
  readonly displayCode: string;
  readonly slug: string;
  readonly outcome: CodingOutcome;
  readonly verdict: Verdict | null;
  readonly points: number;
  readonly maxPoints: number;
  /** What they answered it in, or null for a blank question. */
  readonly language: PaperLanguageView | null;
  /** What this question would have accepted (Phase 13a/13c). */
  readonly accepted: readonly PaperLanguageView[];
  readonly passedCases: number;
  readonly totalCases: number;
  readonly handedInAt: Date | null;
  /** How many times they handed this question in. */
  readonly handedIn: number;
  readonly compileOutput: string | null;
  /** Their program, or null when the source has been purged. */
  readonly source: string | null;
  readonly sourceBytes: number;
  readonly purged: boolean;
  /** Phase 13i: decided after the paper, with the reason staff wrote. */
  readonly moderation: QuestionModeration;
  readonly moderationReason: string | null;
}

export type ScriptAnswer = ScriptMcq | ScriptCoding;

export interface AttemptScript {
  readonly attemptId: string;
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly collegeId: string;
  readonly name: string;
  readonly attemptNumber: number;
  readonly status: string;
  readonly startedAt: Date;
  readonly submittedAt: Date | null;
  readonly hall: string | null;
  readonly seatLabel: string | null;
  /**
   * False while the paper is still being sat, in which case `answers` is
   * empty and the page says why rather than showing a half-written script.
   */
  readonly finished: boolean;
  /** The stored paper would not parse: nothing can be laid out from it. */
  readonly layoutUnreadable: boolean;
  readonly answers: readonly ScriptAnswer[];
  readonly points: number;
  readonly maxPoints: number;
  /** The code as it was written, question by question, live or finished. */
  readonly history: readonly ScriptHistory[];
}

/** One "Submit code" check: judged against every test, not a mark. */
export interface ScriptCheck {
  readonly at: Date;
  readonly verdict: Verdict | null;
  readonly status: string;
  readonly passedCases: number;
  readonly totalCases: number;
  readonly language: PaperLanguageView | null;
  /** Its code, from the history, or null for a check from before the history was kept. */
  readonly source: string | null;
  readonly compileOutput: string | null;
}

/** One revision of the code: a save that changed it, a run, a check or the hand-in. */
export interface ScriptRevision {
  readonly at: Date;
  /** Milliseconds into the sitting. */
  readonly atMs: number;
  readonly trigger: "SAVE" | "RUN" | "CHECK" | "HAND_IN";
  readonly language: PaperLanguageView | null;
  readonly source: string;
}

export interface ScriptHistory {
  readonly position: number;
  readonly sourcePosition: number;
  readonly title: string;
  readonly displayCode: string;
  /** The newest code the server holds, or null when the question was never touched. */
  readonly latest: {
    readonly source: string;
    readonly language: PaperLanguageView | null;
    readonly savedAt: Date;
  } | null;
  /** Newest first. */
  readonly checks: readonly ScriptCheck[];
  /** Newest first, at most `HISTORY_PER_QUESTION`. */
  readonly revisions: readonly ScriptRevision[];
  /** How many revisions there are in all, when more than are shown. */
  readonly revisionCount: number;
}

/** Revisions shown per question; the rest are counted. */
export const HISTORY_PER_QUESTION = 40;

/** A sitting that is over, and whose script is therefore worth showing. */
const FINISHED: readonly string[] = ["SUBMITTED", "AUTO_SUBMITTED", "TERMINATED", "EXPIRED", "VOIDED"];

/** At most this much of one program, so a pathological paste cannot hang a page. */
export const SOURCE_RENDER_LIMIT = 200_000;

export async function getAttemptScript(
  actorId: string,
  scope: StudentScope,
  attemptId: string,
): Promise<AttemptScript | null> {
  noStore();

  const attempt = await db.assessmentAttempt.findFirst({
    where: { id: attemptId, user: scopedStudentWhere(scope) },
    select: {
      id: true,
      userId: true,
      attemptNumber: true,
      status: true,
      startedAt: true,
      submittedAt: true,
      seatLabel: true,
      layout: true,
      user: { select: { collegeId: true, firstName: true, lastName: true } },
      examSession: { select: { label: true } },
      assessment: { select: { id: true, title: true, allowedLanguages: true } },
      mcqAnswers: { select: { mcqId: true, chosenIndex: true } },
    },
  });
  if (!attempt) return null;

  // Before the rows, deliberately. See the module comment.
  await audit({
    actorId,
    action: "assessment.script.read",
    entityType: "AssessmentAttempt",
    entityId: attempt.id,
    targetUserId: attempt.userId,
    sensitivity: "SENSITIVE",
    metadata: {
      assessmentId: attempt.assessment.id,
      status: attempt.status,
      // Read while the paper was still being sat (trial-run fix).
      ...(FINISHED.includes(attempt.status) ? {} : { live: true }),
    },
    ipHash: await requestIpHash(),
  });

  const head = {
    attemptId: attempt.id,
    assessmentId: attempt.assessment.id,
    assessmentTitle: attempt.assessment.title,
    collegeId: attempt.user.collegeId,
    name: `${attempt.user.firstName} ${attempt.user.lastName}`.trim(),
    attemptNumber: attempt.attemptNumber,
    status: attempt.status,
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt,
    hall: attempt.examSession?.label ?? null,
    seatLabel: attempt.seatLabel,
  };
  const nothing = { ...head, answers: [], points: 0, maxPoints: 0, history: [] };
  const finished = FINISHED.includes(attempt.status);

  let layout;
  try {
    layout = parseAttemptLayout(attempt.layout);
  } catch {
    // A broken record, not a blank paper: said rather than guessed at, the
    // same way the marking reports it (`admin-assessment-results.ts`).
    return { ...nothing, finished, layoutUnreadable: true };
  }

  const paperLanguages = normalisePaperLanguages(attempt.assessment.allowedLanguages);
  const [questions, mcqs] = await Promise.all([
    db.assessmentProblem.findMany({
      where: { assessmentId: attempt.assessment.id },
      select: {
        id: true,
        position: true,
        points: true,
        problemVersionId: true,
        allowedLanguages: true,
        moderation: true,
        moderationReason: true,
        problemVersion: {
          select: { title: true, problem: { select: { displayCode: true, slug: true } } },
        },
        // Question pools: the problem this candidate drew may be one of these.
        alternatives: {
          select: {
            problemVersionId: true,
            problemVersion: { select: { title: true, problem: { select: { displayCode: true, slug: true } } } },
          },
        },
      },
    }),
    db.assessmentMcq.findMany({
      where: { assessmentId: attempt.assessment.id },
      select: {
        id: true,
        position: true,
        points: true,
        stem: true,
        options: true,
        correctIndex: true,
        explanation: true,
        moderation: true,
        moderationReason: true,
      },
    }),
  ]);
  const questionById = new Map(questions.map((q) => [q.id, q]));
  const mcqById = new Map(mcqs.map((m) => [m.id, m]));
  /**
   * Every problem on the paper by its version, whichever question holds it.
   * A pooled question's draw is among its own alternatives, but a random
   * set's draw may be any problem of the set, so the problem a candidate
   * was asked is looked up paper-wide by the version their layout froze.
   */
  const problemByVersion = new Map<string, { title: string; displayCode: string; slug: string }>();
  for (const question of questions) {
    problemByVersion.set(question.problemVersionId, {
      title: question.problemVersion.title,
      displayCode: question.problemVersion.problem.displayCode,
      slug: question.problemVersion.problem.slug,
    });
    for (const alternative of question.alternatives) {
      problemByVersion.set(alternative.problemVersionId, {
        title: alternative.problemVersion.title,
        displayCode: alternative.problemVersion.problem.displayCode,
        slug: alternative.problemVersion.problem.slug,
      });
    }
  }

  /**
   * The code as it was written (trial-run fix): newest per question, every
   * check, and the history. Read for a live sitting and a finished one.
   * The checks are scoped again on the student; the other two tables hang
   * off this attempt, which came from a scoped query.
   */
  const [answersNow, revisions, checks] = await Promise.all([
    db.attemptAnswer.findMany({
      where: { attemptId: attempt.id },
      select: { questionId: true, language: true, source: true, updatedAt: true },
    }),
    db.attemptCodeRevision.findMany({
      where: { attemptId: attempt.id },
      orderBy: { createdAt: "desc" },
      take: 2_000,
      select: {
        questionId: true,
        trigger: true,
        language: true,
        source: true,
        sourceSha256: true,
        atMs: true,
        createdAt: true,
      },
    }),
    db.submission.findMany({
      where: { checkAttemptId: attempt.id, user: scopedStudentWhere(scope) },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: {
        problemVersionId: true,
        status: true,
        verdict: true,
        score: true,
        maxScore: true,
        passedCases: true,
        totalCases: true,
        language: true,
        sourceSha256: true,
        compileOutput: true,
        createdAt: true,
      },
    }),
  ]);
  const languageView = (key: string): PaperLanguageView | null => paperLanguageViews([key])[0] ?? null;
  const answerByQuestion = new Map(answersNow.map((a) => [a.questionId, a]));
  const history: ScriptHistory[] = layout.questions.flatMap((laid, index) => {
    const question = questionById.get(laid.questionId);
    if (question === undefined) return [];
    const problem = problemByVersion.get(laid.problemVersionId);
    const mine = revisions.filter((r) => r.questionId === laid.questionId);
    const now = answerByQuestion.get(laid.questionId);
    return [
      {
        position: index + 1,
        sourcePosition: question.position,
        title: problem?.title ?? question.problemVersion.title,
        displayCode: problem?.displayCode ?? question.problemVersion.problem.displayCode,
        latest:
          now === undefined
            ? null
            : {
                source: now.source.slice(0, SOURCE_RENDER_LIMIT),
                language: languageView(now.language),
                savedAt: now.updatedAt,
              },
        checks: checks
          .filter((c) => c.problemVersionId === laid.problemVersionId)
          .map((c) => {
            // The check's code is the CHECK revision of the same text, made
            // in the same request just before the check's own row.
            const code = mine.find(
              (r) =>
                r.trigger === "CHECK" &&
                r.sourceSha256 === c.sourceSha256 &&
                Math.abs(r.createdAt.getTime() - c.createdAt.getTime()) < 120_000,
            );
            return {
              at: c.createdAt,
              verdict: (c.verdict as Verdict | null) ?? null,
              status: c.status,
              passedCases: c.passedCases,
              totalCases: c.totalCases,
              language: languageView(c.language),
              source: code ? code.source.slice(0, SOURCE_RENDER_LIMIT) : null,
              compileOutput: c.compileOutput,
            };
          }),
        revisions: mine.slice(0, HISTORY_PER_QUESTION).map((r) => ({
          at: r.createdAt,
          atMs: r.atMs,
          trigger: r.trigger,
          language: languageView(r.language),
          source: r.source.slice(0, SOURCE_RENDER_LIMIT),
        })),
        revisionCount: mine.length,
      },
    ];
  });

  if (!finished) {
    return { ...nothing, finished: false, layoutUnreadable: false, history };
  }

  /**
   * Their submissions, newest first, scoped AGAIN on the student.
   *
   * The attempt id above came from a scoped query, and an id list carries
   * no evidence of where it came from — the same argument
   * `admin-assessment-results.ts` makes, and the same one
   * `tests/repo/admin-scope.test.ts` asks for.
   */
  const submissions = await db.submission.findMany({
    where: { assessmentAttemptId: attempt.id, user: scopedStudentWhere(scope) },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      problemVersionId: true,
      verdict: true,
      score: true,
      maxScore: true,
      status: true,
      language: true,
      passedCases: true,
      totalCases: true,
      compileOutput: true,
      sourceBytes: true,
      sourceSha256: true,
      createdAt: true,
    },
  });
  const latest = new Map<string, (typeof submissions)[number]>();
  const handedIn = new Map<string, number>();
  for (const submission of submissions) {
    if (!latest.has(submission.problemVersionId)) latest.set(submission.problemVersionId, submission);
    handedIn.set(submission.problemVersionId, (handedIn.get(submission.problemVersionId) ?? 0) + 1);
  }
  /**
   * The mark, as the results page computes it: a hand-in byte-identical to
   * a program that already passed a check in this sitting counts as passed
   * (`settleHandIn`). The source shown stays the hand-in's -- it is the
   * same program -- and the verdict and counts are the judging that
   * earned the mark.
   */
  const settledChecks = checks
    .filter((c) => c.status === "DONE" && (c.verdict === "AC" || c.verdict === "PARTIAL"))
    .map((c) => ({ ...c, id: "", sourceBytes: 0 }));
  const markedBy = new Map<string, (typeof submissions)[number] | (typeof settledChecks)[number]>();
  for (const [version, handIn] of latest) markedBy.set(version, settleHandIn<(typeof settledChecks)[number] | (typeof submissions)[number]>(handIn, settledChecks).row);

  /**
   * The programs themselves — the one read of `submissionSource` in all of
   * the admin code, exempted by name in the fence. Only the submissions
   * that count, so a candidate who handed a question in nine times costs
   * one row rather than nine.
   */
  const wanted = [...latest.values()].map((s) => s.id);
  const sources =
    wanted.length === 0
      ? []
      : await db.submissionSource.findMany({
          where: { submissionId: { in: wanted } },
          select: { submissionId: true, source: true, archivedAt: true },
        });
  const sourceById = new Map(sources.map((row) => [row.submissionId, row]));

  const answers: ScriptAnswer[] = [];

  // The candidate's palette order: programs as their layout shuffled them,
  // then the choice questions in the paper's order (exam-session.tsx).
  for (const laid of layout.questions) {
    const question = questionById.get(laid.questionId);
    if (question === undefined) continue;
    /**
     * The problem THIS candidate was asked, from their frozen layout
     * (question pools): for a pooled question it may be an alternative,
     * and its title, code and submissions are that problem's.
     */
    const askedVersion = laid.problemVersionId;
    const asked = problemByVersion.get(askedVersion) ?? {
      title: question.problemVersion.title,
      displayCode: question.problemVersion.problem.displayCode,
      slug: question.problemVersion.problem.slug,
    };
    const submission = latest.get(askedVersion) ?? null;
    const judged = markedBy.get(askedVersion) ?? null;
    const mark = markCoding({
      questionId: question.id,
      points: question.points,
      moderation: question.moderation,
      submission:
        judged === null
          ? null
          : {
              verdict: (judged.verdict as Verdict | null) ?? null,
              score: judged.score,
              maxScore: judged.maxScore,
              terminal: judged.status === "DONE" || judged.status === "INTERNAL_ERROR",
              language: judged.language,
            },
    });
    const stored = submission === null ? null : (sourceById.get(submission.id) ?? null);
    const purged = submission !== null && (stored === null || stored.archivedAt !== null);
    answers.push({
      kind: "coding",
      position: answers.length + 1,
      sourcePosition: question.position,
      title: asked.title,
      displayCode: asked.displayCode,
      slug: asked.slug,
      outcome: mark.outcome,
      verdict: mark.verdict,
      points: mark.points,
      maxPoints: mark.maxPoints,
      moderation: question.moderation,
      moderationReason: question.moderationReason,
      language: mark.language === null ? null : (paperLanguageViews([mark.language])[0] ?? null),
      /**
       * What the question accepted, read from the FROZEN layout first: an
       * edit to the paper or the question since the sitting must not
       * change what this candidate was told. `questionLanguages` is the
       * one place that narrowing is decided, including its "narrowed to
       * nothing means the paper's set" rule.
       */
      accepted: paperLanguageViews(
        questionLanguages({ question: laid.languages ?? question.allowedLanguages, paper: paperLanguages }),
      ),
      passedCases: judged?.passedCases ?? 0,
      totalCases: judged?.totalCases ?? 0,
      handedInAt: submission?.createdAt ?? null,
      handedIn: handedIn.get(askedVersion) ?? 0,
      compileOutput: judged?.compileOutput ?? null,
      source: purged ? null : (stored?.source.slice(0, SOURCE_RENDER_LIMIT) ?? null),
      sourceBytes: submission?.sourceBytes ?? 0,
      purged,
    });
  }

  const chosen = new Map(attempt.mcqAnswers.map((a) => [a.mcqId, a.chosenIndex]));
  for (const laid of layout.mcqs ?? []) {
    const mcq = mcqById.get(laid.mcqId);
    if (mcq === undefined) continue;
    const chosenShownIndex = chosen.get(laid.mcqId) ?? null;
    const mark = markMcq({
      mcqId: mcq.id,
      points: mcq.points,
      moderation: mcq.moderation,
      optionOrder: laid.optionOrder,
      correctIndex: mcq.correctIndex,
      chosenShownIndex,
    });
    answers.push({
      kind: "mcq",
      position: answers.length + 1,
      sourcePosition: mcq.position,
      stem: mcq.stem,
      // The order they were shown, which is the only order their answer
      // means anything in.
      options: laid.optionOrder.flatMap((storedIndex, shownIndex) => {
        const text = mcq.options[storedIndex];
        if (text === undefined) return [];
        return [{ text, chosen: chosenShownIndex === shownIndex, correct: storedIndex === mcq.correctIndex }];
      }),
      outcome: mark.outcome,
      points: mark.points,
      maxPoints: mark.maxPoints,
      explanation: mcq.explanation,
      moderation: mcq.moderation,
      moderationReason: mcq.moderationReason,
    });
  }

  return {
    ...head,
    finished: true,
    layoutUnreadable: false,
    history,
    answers,
    points: answers.reduce((sum, a) => sum + a.points, 0),
    maxPoints: answers.reduce((sum, a) => sum + a.maxPoints, 0),
  };
}
