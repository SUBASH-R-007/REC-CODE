import { z } from "zod";
import { shuffled } from "./exam-randomise";
import { APTITUDE_AREAS, APTITUDE_TOPICS } from "./aptitude-taxonomy";
import { gradeAnswer, sectionPercent, type AnswerKey, type AnswerState } from "./aptitude-grading";

/**
 * Aptitude quizzes (December 2026): the rules, with no database in them.
 *
 *   - when a quiz is open, and when a running attempt is over;
 *   - what each student's paper holds: the named questions, plus random
 *     draws from the bank, laid out per attempt;
 *   - how an answer is stored and an attempt marked;
 *   - what a finished attempt may show, and when;
 *   - which question practice offers next.
 *
 * Shared by the web app and the scheduler, so an attempt handed in by the
 * student and one handed in by the clock are marked by the same lines.
 */

export const APTITUDE_QUIZ_LIMITS = Object.freeze({
  titleMax: 160,
  instructionsMax: 4_000,
  /** Questions one attempt may show, named and drawn together. */
  questionsMax: 100,
  drawsMax: 30,
  attemptsMax: 100,
  minutesMax: 600,
  leavesMax: 50,
  marksMax: 100,
  audienceMax: 200,
});

/** Grace for a hand-in to arrive after the attempt's time is up. */
export const APTITUDE_QUIZ_GRACE_MS = 30_000;

export const APTITUDE_QUIZ_STATUSES = ["DRAFT", "PUBLISHED", "CLOSED"] as const;
export type AptitudeQuizStatus = (typeof APTITUDE_QUIZ_STATUSES)[number];
export const APTITUDE_QUIZ_REVEALS = ["NEVER", "AFTER_SUBMIT", "AFTER_CLOSE"] as const;
export type AptitudeQuizReveal = (typeof APTITUDE_QUIZ_REVEALS)[number];
export const APTITUDE_QUIZ_ENDINGS = ["STUDENT", "TIME", "LEFT_WINDOW", "STAFF"] as const;
export type AptitudeQuizEnding = (typeof APTITUDE_QUIZ_ENDINGS)[number];

/** How an attempt ended, in words for staff. */
export const APTITUDE_QUIZ_ENDING_LABEL: Readonly<Record<AptitudeQuizEnding, string>> = {
  STUDENT: "Handed in by the student",
  TIME: "Time ran out",
  LEFT_WINDOW: "Left the window too often",
  STAFF: "Quiz closed by staff",
};

// ── Settings ────────────────────────────────────────────────────────────

const L = APTITUDE_QUIZ_LIMITS;
const optionalInt = (min: number, max: number, what: string) =>
  z.number().int(`${what} must be a whole number.`).min(min, `${what} must be at least ${min}.`).max(max, `${what} can be at most ${max}.`).nullable();

export const aptitudeQuizSettingsSchema = z
  .object({
    title: z.string().trim().min(3, "Give the quiz a title of at least 3 characters.").max(L.titleMax),
    instructions: z.string().trim().max(L.instructionsMax, `Instructions can be at most ${L.instructionsMax} characters.`),
    opensAt: z.coerce.date().nullable(),
    closesAt: z.coerce.date().nullable(),
    timeLimitMinutes: optionalInt(1, L.minutesMax, "The time limit"),
    maxAttempts: optionalInt(1, L.attemptsMax, "Attempts"),
    passPercent: z.number().int().min(0, "The pass mark is 0 to 100.").max(100, "The pass mark is 0 to 100."),
    marksPerCorrect: z.number().positive("A right answer must be worth something.").max(L.marksMax),
    /** Percent of a question's marks lost by a wrong answer. */
    negativePercent: z.number().min(0, "Negative marking is 0 to 100%.").max(100, "Negative marking is 0 to 100%."),
    shuffleQuestions: z.boolean(),
    shuffleOptions: z.boolean(),
    showMarks: z.enum(APTITUDE_QUIZ_REVEALS),
    showAnswers: z.enum(APTITUDE_QUIZ_REVEALS),
    restricted: z.boolean(),
    maxLeaves: optionalInt(1, L.leavesMax, "The limit on leaving"),
    accessCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{4,12}$/, "A code is 4 to 12 letters and digits.")
      .nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.opensAt && v.closesAt && v.opensAt >= v.closesAt) {
      ctx.addIssue({ code: "custom", path: ["closesAt"], message: "The quiz must close after it opens." });
    }
    if (v.maxLeaves !== null && !v.restricted) {
      ctx.addIssue({ code: "custom", path: ["maxLeaves"], message: "Leaving is only counted in restricted mode." });
    }
    // The answers say the marks: showing the first and not the second hides nothing.
    if (REVEAL_ORDER[v.showAnswers] < REVEAL_ORDER[v.showMarks]) {
      ctx.addIssue({ code: "custom", path: ["showAnswers"], message: "Answers cannot be shown before marks are." });
    }
  });
export type AptitudeQuizSettings = z.output<typeof aptitudeQuizSettingsSchema>;

/** Earlier to later; NEVER is the latest of all. */
const REVEAL_ORDER: Readonly<Record<AptitudeQuizReveal, number>> = { AFTER_SUBMIT: 0, AFTER_CLOSE: 1, NEVER: 2 };

export const aptitudeQuizDrawSchema = z
  .object({
    area: z.enum(APTITUDE_AREAS).nullable(),
    topic: z.enum(APTITUDE_TOPICS).nullable(),
    difficulty: z.enum(["EASY", "MEDIUM", "HARD"]).nullable(),
    quizOnlyPool: z.boolean(),
    count: z.number().int().min(1, "Draw at least one question.").max(L.questionsMax),
  })
  .strict()
  .refine((d) => d.area === null || d.topic === null, "Choose an area or a topic, not both.");
export type AptitudeQuizDrawInput = z.output<typeof aptitudeQuizDrawSchema>;

// ── When it is open ─────────────────────────────────────────────────────

export interface QuizClock {
  readonly status: AptitudeQuizStatus;
  readonly opensAt: Date | null;
  readonly closesAt: Date | null;
  readonly closedAt: Date | null;
}

export type QuizPhase = "draft" | "upcoming" | "open" | "over";

export function quizPhase(quiz: QuizClock, now: Date): QuizPhase {
  if (quiz.status === "DRAFT") return "draft";
  if (quiz.status === "CLOSED") return "over";
  if (quiz.closesAt && quiz.closesAt <= now) return "over";
  if (quiz.opensAt && quiz.opensAt > now) return "upcoming";
  return "open";
}

/** When a running attempt's time is up: its own limit or the quiz's closing, whichever is first; null = untimed. */
export function attemptEndsAt(attempt: { readonly deadlineAt: Date | null }, quiz: QuizClock): Date | null {
  const ends = [attempt.deadlineAt, quiz.closesAt, quiz.status === "CLOSED" ? quiz.closedAt : null].filter((d): d is Date => d !== null);
  return ends.length === 0 ? null : new Date(Math.min(...ends.map((d) => d.getTime())));
}

/**
 * Whether a running attempt is over, and why. `grace` lets a hand-in sent at
 * zero still arrive; a quiz staff closed has none, since nobody was counting
 * down to it.
 */
export function attemptOver(
  attempt: { readonly deadlineAt: Date | null },
  quiz: QuizClock,
  now: Date,
  grace = APTITUDE_QUIZ_GRACE_MS,
): { readonly ending: "TIME" | "STAFF"; readonly at: Date } | null {
  const ends = attemptEndsAt(attempt, quiz);
  if (!ends) return null;
  const byStaff = quiz.status === "CLOSED" && quiz.closedAt !== null && ends.getTime() === quiz.closedAt.getTime();
  if (now.getTime() < ends.getTime() + (byStaff ? 0 : grace)) return null;
  return { ending: byStaff ? "STAFF" : "TIME", at: ends };
}

/** Restricted mode with a limit: has the student left once too often? */
export function leftTooOften(quiz: { readonly restricted: boolean; readonly maxLeaves: number | null }, leaves: number): boolean {
  return quiz.restricted && quiz.maxLeaves !== null && leaves > quiz.maxLeaves;
}

/** May a finished attempt show this (its marks, or its answers) now? */
export function mayShow(when: AptitudeQuizReveal, quiz: QuizClock, now: Date): boolean {
  if (when === "NEVER") return false;
  return when === "AFTER_SUBMIT" || quizPhase(quiz, now) === "over";
}

/**
 * Why a student's finished attempts do not show the worked answers yet; null
 * when they do. While the quiz is open, an attempt they could still use or
 * have running would be answered with them.
 */
export function answersWait(
  quiz: QuizClock & { readonly showAnswers: AptitudeQuizReveal; readonly maxAttempts: number | null },
  attempts: readonly { readonly submittedAt: Date | null }[],
  now: Date,
): string | null {
  if (quiz.showAnswers === "NEVER") return "This quiz does not show its answers.";
  if (!mayShow(quiz.showAnswers, quiz, now)) return "Worked answers are shown once the quiz has closed.";
  if (quizPhase(quiz, now) === "over") return null;
  if (attempts.some((a) => a.submittedAt === null)) return "Finish the attempt you have open to see the worked answers.";
  if (quiz.maxAttempts !== null && attempts.length < quiz.maxAttempts) return "Worked answers are shown once you have used every attempt.";
  return null;
}

// ── The paper ───────────────────────────────────────────────────────────

/** One question as an attempt shows it: stored option indexes in display order; empty for a number. */
export interface QuizPaperEntry {
  readonly q: string;
  readonly o: readonly number[];
}

export interface PaperQuestion {
  readonly id: string;
  readonly optionCount: number;
  readonly passageId: string | null;
}

/**
 * Lay a paper out. Questions on one passage always stay together, in their
 * given order, wherever the passage lands.
 */
export function layoutPaper(
  questions: readonly PaperQuestion[],
  options: { readonly shuffleQuestions: boolean; readonly shuffleOptions: boolean },
  random: () => number,
): QuizPaperEntry[] {
  const blocks = new Map<string, PaperQuestion[]>();
  for (const q of questions) {
    const key = q.passageId === null ? `q:${q.id}` : `p:${q.passageId}`;
    blocks.set(key, [...(blocks.get(key) ?? []), q]);
  }
  const order = options.shuffleQuestions ? shuffled([...blocks.values()], random) : [...blocks.values()];
  return order.flat().map((q) => {
    const indexes = Array.from({ length: q.optionCount }, (_, i) => i);
    return { q: q.id, o: options.shuffleOptions ? shuffled(indexes, random) : indexes };
  });
}

/** A paper read back from the database; anything that is not one is empty. */
export function parsePaper(value: unknown): QuizPaperEntry[] {
  if (!Array.isArray(value)) return [];
  const out: QuizPaperEntry[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return [];
    const { q, o } = entry as { q?: unknown; o?: unknown };
    if (typeof q !== "string" || !Array.isArray(o) || !o.every((i) => Number.isInteger(i) && i >= 0)) return [];
    out.push({ q, o: o as number[] });
  }
  return out;
}

/** A draw with the ids it may choose from. */
export interface DrawPool {
  readonly key: string;
  readonly count: number;
  readonly pool: readonly string[];
}

/** The narrowest pool chooses first, so a wide draw cannot use up a narrow one's questions. */
const narrowestFirst = (draws: readonly DrawPool[]) => [...draws].sort((a, b) => a.pool.length - b.pool.length);

/**
 * The draws the bank cannot be sure to fill. Worst case, not luck: a draw is
 * short if every draw that chooses before it could have taken its questions,
 * so a quiz that passes here never refuses a student for want of questions.
 */
export function drawShortfalls(
  draws: readonly DrawPool[],
  named: ReadonlySet<string>,
): Array<{ readonly key: string; readonly wanted: number; readonly sure: number }> {
  const out: Array<{ key: string; wanted: number; sure: number }> = [];
  const before: Array<{ pool: Set<string>; count: number }> = [];
  for (const draw of narrowestFirst(draws)) {
    const own = new Set(draw.pool.filter((id) => !named.has(id)));
    const lost = before.reduce((sum, b) => {
      let shared = 0;
      for (const id of own) if (b.pool.has(id)) shared += 1;
      return sum + Math.min(shared, b.count);
    }, 0);
    const sure = Math.max(0, own.size - lost);
    if (sure < draw.count) out.push({ key: draw.key, wanted: draw.count, sure });
    before.push({ pool: own, count: draw.count });
  }
  return out;
}

/** Choose the questions for one attempt, in the order the draws were given; null when a pool ran short. */
export function pickDraws(draws: readonly DrawPool[], named: ReadonlySet<string>, random: () => number): string[] | null {
  const used = new Set(named);
  const picked = new Map<string, string[]>();
  for (const draw of narrowestFirst(draws)) {
    const free = shuffled(
      [...new Set(draw.pool)].filter((id) => !used.has(id)),
      random,
    ).slice(0, draw.count);
    if (free.length < draw.count) return null;
    for (const id of free) used.add(id);
    picked.set(draw.key, free);
  }
  return draws.flatMap((d) => picked.get(d.key) ?? []);
}

// ── Answers ─────────────────────────────────────────────────────────────

/** One answer as stored: the question's OWN option indexes, never the shown ones. */
export interface StoredQuizAnswer {
  readonly s: readonly number[];
  readonly n: number | null;
  /** Marked by the student to come back to. */
  readonly m?: true;
}
export type StoredQuizAnswers = Readonly<Record<string, StoredQuizAnswer>>;

/** One answer as the page sends it: positions as SHOWN. */
export const quizResponseSchema = z
  .object({
    picks: z.array(z.number().int().min(0).max(7)).max(8),
    number: z.number().finite().nullable(),
    marked: z.boolean(),
  })
  .strict();
export type QuizResponse = z.output<typeof quizResponseSchema>;

export const quizResponsesSchema = z
  .record(z.string().min(1).max(64), quizResponseSchema)
  .refine((r) => Object.keys(r).length <= L.questionsMax, "Too many answers.");

/** What the student sent, mapped through their own paper. Nothing they were not shown survives. */
export function storeResponses(paper: readonly QuizPaperEntry[], responses: Readonly<Record<string, QuizResponse>>): Record<string, StoredQuizAnswer> {
  const out: Record<string, StoredQuizAnswer> = {};
  for (const entry of paper) {
    const r = Object.hasOwn(responses, entry.q) ? responses[entry.q] : undefined;
    if (!r) continue;
    const choice = entry.o.length > 0;
    const picks = choice ? [...new Set(r.picks.filter((p) => p < entry.o.length).map((p) => entry.o[p] as number))].sort((a, b) => a - b) : [];
    const n = choice ? null : r.number;
    if (picks.length === 0 && n === null && !r.marked) continue;
    out[entry.q] = { s: picks, n, ...(r.marked ? { m: true as const } : {}) };
  }
  return out;
}

export function parseStoredAnswers(value: unknown): Record<string, StoredQuizAnswer> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, StoredQuizAnswer> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (typeof raw !== "object" || raw === null) continue;
    const { s, n, m } = raw as { s?: unknown; n?: unknown; m?: unknown };
    if (!Array.isArray(s) || !s.every((i) => Number.isInteger(i))) continue;
    out[id] = { s: s as number[], n: typeof n === "number" && Number.isFinite(n) ? n : null, ...(m === true ? { m: true as const } : {}) };
  }
  return out;
}

export interface QuizMarks {
  readonly score: number;
  readonly maxScore: number;
  readonly percent: number;
  readonly correct: number;
  readonly wrong: number;
  readonly unanswered: number;
  readonly states: Readonly<Record<string, AnswerState>>;
}

/**
 * Mark one attempt. The arithmetic is the full mock's (aptitude-grading.ts):
 * a blank scores exactly zero, choosing several is all or nothing, and the
 * percentage never goes below zero.
 */
export function markPaper(
  paper: readonly QuizPaperEntry[],
  keys: ReadonlyMap<string, AnswerKey>,
  answers: StoredQuizAnswers,
  scoring: { readonly marksPerCorrect: number; readonly negativeMarkFraction: number },
): QuizMarks {
  const states: Record<string, AnswerState> = {};
  let score = 0;
  let asked = 0;
  const count = { CORRECT: 0, WRONG: 0, UNANSWERED: 0 };
  for (const entry of paper) {
    const key = keys.get(entry.q);
    if (!key) continue;
    asked += 1;
    const a = answers[entry.q];
    const graded = gradeAnswer(key, { selectedIndexes: a?.s ?? [], numericValue: a?.n ?? null }, scoring);
    states[entry.q] = graded.state;
    count[graded.state] += 1;
    score += graded.awarded;
  }
  const maxScore = round(asked * scoring.marksPerCorrect);
  return {
    score: round(score),
    maxScore,
    percent: sectionPercent(score, maxScore),
    correct: count.CORRECT,
    wrong: count.WRONG,
    unanswered: count.UNANSWERED,
    states,
  };
}

const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000 + 0;

// ── Practice: what comes next ───────────────────────────────────────────

/** Which questions a student asked to practise. */
export const PRACTICE_SETS = ["all", "new", "wrong", "saved"] as const;
export type PracticeSet = (typeof PRACTICE_SETS)[number];

export interface PracticeCandidate {
  readonly id: string;
  /** Null = never answered by this student. */
  readonly lastCorrect: boolean | null;
  readonly lastAnsweredAt: Date | null;
  readonly saved: boolean;
}

export function inPracticeSet(q: PracticeCandidate, set: PracticeSet): boolean {
  if (set === "new") return q.lastCorrect === null;
  if (set === "wrong") return q.lastCorrect === false;
  if (set === "saved") return q.saved;
  return true;
}

/**
 * The next practice question for ONE student: one they have never answered,
 * then the one they got wrong longest ago, then the one they got right
 * longest ago. `rank` orders the unseen ones, so each student meets the bank
 * in an order of their own.
 */
export function nextPractice(
  candidates: readonly PracticeCandidate[],
  set: PracticeSet,
  skip: ReadonlySet<string>,
  rank: (id: string) => string,
): string | null {
  const open = candidates.filter((q) => inPracticeSet(q, set) && !skip.has(q.id));
  const tier = (q: PracticeCandidate) => (q.lastCorrect === null ? 0 : q.lastCorrect ? 2 : 1);
  let best: PracticeCandidate | null = null;
  for (const q of open) {
    if (best === null) best = q;
    else if (tier(q) !== tier(best)) best = tier(q) < tier(best) ? q : best;
    else if (tier(q) === 0) best = rank(q.id) < rank(best.id) ? q : best;
    else if ((q.lastAnsweredAt?.getTime() ?? 0) < (best.lastAnsweredAt?.getTime() ?? 0)) best = q;
  }
  return best?.id ?? null;
}
