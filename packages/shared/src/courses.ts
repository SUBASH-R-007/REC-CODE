/**
 * Courses (December 2026): the rules every process agrees on. Pure — no I/O,
 * no clock of its own, no randomness of its own — so the web app, the
 * converter and the tests all read the same answer.
 *
 * What is here:
 *   - the limits an admin's input must keep, and which files a course takes;
 *   - when a learning material counts as done, and how much time one
 *     heartbeat may credit;
 *   - how a quiz attempt is laid out and marked;
 *   - when a topic opens, the course score and grade, and whether students
 *     may see them yet.
 */

// ── Limits ──────────────────────────────────────────────────────────────

export const COURSE_LIMITS = Object.freeze({
  titleMax: 160,
  descriptionMax: 4_000,
  topicSummaryMax: 2_000,
  itemTitleMax: 200,
  topicsPerCourse: 100,
  itemsPerTopic: 100,
  questionsPerQuiz: 100,
  stemMax: 4_000,
  optionMax: 1_000,
  explanationMax: 4_000,
  optionsMin: 2,
  optionsMax: 8,
  pointsMax: 100,
  /** Enrolment, per request: the same cap as a named cohort's add. */
  enrolPerAdd: 2_000,
});

/** A document goes through the converter; a video is stored as it is. */
export type CourseMaterialKind = "DOCUMENT" | "VIDEO";

interface MaterialType {
  readonly kind: CourseMaterialKind;
  readonly mime: string;
  readonly label: string;
}

/**
 * Every file type a course takes, by extension. A document is rendered to
 * page images by the converter (LibreOffice for office formats, then
 * poppler), so a student is never sent the file itself; a video is streamed
 * to the player.
 */
export const COURSE_MATERIAL_TYPES: Readonly<Record<string, MaterialType>> = Object.freeze({
  pdf: { kind: "DOCUMENT", mime: "application/pdf", label: "PDF" },
  doc: { kind: "DOCUMENT", mime: "application/msword", label: "Word document" },
  docx: {
    kind: "DOCUMENT",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    label: "Word document",
  },
  ppt: { kind: "DOCUMENT", mime: "application/vnd.ms-powerpoint", label: "PowerPoint" },
  pptx: {
    kind: "DOCUMENT",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    label: "PowerPoint",
  },
  pps: { kind: "DOCUMENT", mime: "application/vnd.ms-powerpoint", label: "PowerPoint show" },
  ppsx: {
    kind: "DOCUMENT",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    label: "PowerPoint show",
  },
  xls: { kind: "DOCUMENT", mime: "application/vnd.ms-excel", label: "Excel workbook" },
  xlsx: {
    kind: "DOCUMENT",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    label: "Excel workbook",
  },
  odt: { kind: "DOCUMENT", mime: "application/vnd.oasis.opendocument.text", label: "OpenDocument text" },
  odp: { kind: "DOCUMENT", mime: "application/vnd.oasis.opendocument.presentation", label: "OpenDocument presentation" },
  ods: { kind: "DOCUMENT", mime: "application/vnd.oasis.opendocument.spreadsheet", label: "OpenDocument spreadsheet" },
  rtf: { kind: "DOCUMENT", mime: "application/rtf", label: "Rich text" },
  txt: { kind: "DOCUMENT", mime: "text/plain", label: "Text" },
  mp4: { kind: "VIDEO", mime: "video/mp4", label: "MP4 video" },
  webm: { kind: "VIDEO", mime: "video/webm", label: "WebM video" },
});

/** Largest upload per kind. Caddy allows 320 MB per request. */
export const COURSE_UPLOAD_MAX_BYTES: Readonly<Record<CourseMaterialKind, number>> = Object.freeze({
  DOCUMENT: 50 * 1024 * 1024,
  VIDEO: 300 * 1024 * 1024,
});

/** Most pages the converter renders from one document. */
export const COURSE_MAX_PAGES = 500;

/** Lower-case extension of a file name, or "" when it has none. */
export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 || dot === fileName.length - 1 ? "" : fileName.slice(dot + 1).toLowerCase();
}

/** The type of an upload by its name, or null when a course does not take it. */
export function materialTypeOf(fileName: string): MaterialType | null {
  const ext = fileExtension(fileName);
  return Object.prototype.hasOwnProperty.call(COURSE_MATERIAL_TYPES, ext) ? (COURSE_MATERIAL_TYPES[ext] ?? null) : null;
}

/** `.pdf, .docx, …` for a file picker's accept attribute. */
export const COURSE_ACCEPT = Object.keys(COURSE_MATERIAL_TYPES)
  .map((ext) => `.${ext}`)
  .join(",");

// ── Learning materials: heartbeats and completion ───────────────────────

export const MATERIAL_POLICY = Object.freeze({
  /** The viewer reports this often while it is in front and focused. */
  pingIntervalMs: 15_000,
  /** Pings closer together than this are refused (a retry, or a script). */
  minPingGapMs: 10_000,
  /** At most this much time is credited by one ping. */
  maxCreditSeconds: 30,
  /** Default time a student must spend in a document's viewer. */
  defaultMinSeconds: 120,
  /** Share of a video that must be watched. */
  videoWatchFraction: 0.9,
});

/**
 * How many seconds one heartbeat may credit: never more than the student
 * claims, than the wall clock moved since the last accepted ping, or than
 * the per-ping cap. The first ping only starts the clock (credit 0), so even
 * the opening claim is bounded by real time.
 */
export function decideMaterialPing(args: {
  readonly claimedSeconds: number;
  readonly lastPingAt: Date | null;
  readonly now: Date;
}): { readonly ok: true; readonly credit: number } | { readonly ok: false; readonly retryAfterMs: number } {
  if (args.lastPingAt === null) return { ok: true, credit: 0 };
  const elapsedMs = args.now.getTime() - args.lastPingAt.getTime();
  if (elapsedMs < MATERIAL_POLICY.minPingGapMs) {
    return { ok: false, retryAfterMs: MATERIAL_POLICY.minPingGapMs - Math.max(0, elapsedMs) };
  }
  const claimed = Number.isFinite(args.claimedSeconds) ? Math.max(0, Math.floor(args.claimedSeconds)) : 0;
  const credit = Math.min(claimed, Math.floor(elapsedMs / 1000), MATERIAL_POLICY.maxCreditSeconds);
  return { ok: true, credit };
}

/** Pages seen so far plus the new ones: valid (1..pageCount), unique, ascending. */
export function mergePagesSeen(seen: readonly number[], reported: readonly number[], pageCount: number): number[] {
  const all = new Set<number>();
  for (const p of [...seen, ...reported]) {
    if (Number.isInteger(p) && p >= 1 && p <= pageCount) all.add(p);
  }
  return [...all].sort((a, b) => a - b);
}

/** Seconds of a video that must be watched for it to count as done. */
export function videoSecondsRequired(durationSeconds: number): number {
  return Math.max(1, Math.ceil(durationSeconds * MATERIAL_POLICY.videoWatchFraction));
}

/**
 * Whether a material is done.
 *   DOCUMENT  every page seen AND at least `minSeconds` in the viewer.
 *   VIDEO     at least 90% of its length watched (at normal speed or faster
 *             counts as real time watched, never more).
 */
export function materialDone(args: {
  readonly kind: CourseMaterialKind;
  readonly pageCount: number | null;
  readonly durationSeconds: number | null;
  readonly minSeconds: number;
  readonly pagesSeen: readonly number[];
  readonly activeSeconds: number;
}): boolean {
  if (args.kind === "DOCUMENT") {
    if (args.pageCount === null || args.pageCount < 1) return false;
    const seen = mergePagesSeen(args.pagesSeen, [], args.pageCount);
    return seen.length === args.pageCount && args.activeSeconds >= args.minSeconds;
  }
  if (args.durationSeconds === null || args.durationSeconds < 1) return false;
  return args.activeSeconds >= videoSecondsRequired(args.durationSeconds);
}

// ── Quizzes ─────────────────────────────────────────────────────────────

export interface QuizQuestionKey {
  readonly id: string;
  readonly options: readonly string[];
  readonly correctIndexes: readonly number[];
  readonly points: number;
}

/** One question as an attempt shows it: stored option indexes, in display order. */
export interface QuizLayoutEntry {
  readonly q: string;
  readonly o: readonly number[];
}

/** A deterministic shuffle: `random` returns [0, 1), and the caller decides where it comes from. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The order an attempt shows its questions and options in. */
export function quizLayout(
  questions: ReadonlyArray<{ readonly id: string; readonly options: readonly string[] }>,
  shuffle: boolean,
  random: () => number,
): QuizLayoutEntry[] {
  const order = shuffle ? shuffled(questions, random) : [...questions];
  return order.map((q) => {
    const indexes = q.options.map((_, i) => i);
    return { q: q.id, o: shuffle ? shuffled(indexes, random) : indexes };
  });
}

/** A layout read back from the database, or null when it is not one. */
export function parseQuizLayout(value: unknown): QuizLayoutEntry[] | null {
  if (!Array.isArray(value)) return null;
  const out: QuizLayoutEntry[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return null;
    const { q, o } = entry as { q?: unknown; o?: unknown };
    if (typeof q !== "string" || !Array.isArray(o) || !o.every((i) => Number.isInteger(i) && i >= 0)) return null;
    out.push({ q, o: o as number[] });
  }
  return out;
}

/**
 * The student's choices, sent as DISPLAY positions per question, turned into
 * stored option indexes through the attempt's own layout. A question not in
 * the layout, or a position the layout does not have, is dropped: nothing a
 * student sends can name an option they were not shown.
 */
export function storedAnswers(
  layout: readonly QuizLayoutEntry[],
  chosen: Readonly<Record<string, readonly number[]>>,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const entry of layout) {
    const picks = chosen[entry.q];
    if (!picks) continue;
    const stored = new Set<number>();
    for (const display of picks) {
      if (!Number.isInteger(display) || display < 0 || display >= entry.o.length) continue;
      stored.add(entry.o[display] as number);
    }
    if (stored.size > 0) out[entry.q] = [...stored].sort((a, b) => a - b);
  }
  return out;
}

/** Exactly the key: every correct option chosen and nothing else. No partial credit, no negative marking. */
export function answerCorrect(correctIndexes: readonly number[], chosen: readonly number[] | undefined): boolean {
  if (!chosen || chosen.length !== correctIndexes.length) return false;
  const key = new Set(correctIndexes);
  return chosen.every((c) => key.has(c)) && new Set(chosen).size === chosen.length;
}

export interface QuizMarking {
  readonly score: number;
  readonly maxScore: number;
  readonly correct: Readonly<Record<string, boolean>>;
}

/**
 * Mark an attempt against the CURRENT key of the questions it showed. A
 * question deleted since the attempt started is left out of both the score
 * and the maximum, so an admin's correction never costs a student marks for
 * a question that no longer exists.
 */
export function markQuiz(
  questions: readonly QuizQuestionKey[],
  layout: readonly QuizLayoutEntry[],
  answers: Readonly<Record<string, readonly number[]>>,
): QuizMarking {
  const byId = new Map(questions.map((q) => [q.id, q]));
  let score = 0;
  let maxScore = 0;
  const correct: Record<string, boolean> = {};
  for (const entry of layout) {
    const q = byId.get(entry.q);
    if (!q) continue;
    maxScore += q.points;
    const ok = answerCorrect(q.correctIndexes, answers[entry.q]);
    correct[entry.q] = ok;
    if (ok) score += q.points;
  }
  return { score, maxScore, correct };
}

/** Score as a whole percentage, or null for a quiz worth nothing. */
export function percentOf(score: number, maxScore: number): number | null {
  if (!(maxScore > 0)) return null;
  return Math.round((score / maxScore) * 1000) / 10;
}

/** Grace a timed attempt gets for the submit to arrive after its deadline. */
export const QUIZ_SUBMIT_GRACE_MS = 30_000;

// ── Topics: when one opens ──────────────────────────────────────────────

export interface TopicGate {
  readonly hidden: boolean;
  readonly releaseAt: Date | null;
}

/** Shown, and released if it has a date. */
export function topicReleased(topic: TopicGate, now: Date): boolean {
  return !topic.hidden && (topic.releaseAt === null || topic.releaseAt.getTime() <= now.getTime());
}

/**
 * Which released topics are locked in a sequential course: a topic is open
 * once every REQUIRED item of every released topic before it is done. In a
 * course that is not sequential nothing is locked. Topics are given in
 * course order; hidden and unreleased ones are not counted (a student cannot
 * finish what they cannot see).
 */
export function lockedTopics(
  sequential: boolean,
  topics: ReadonlyArray<{ readonly id: string; readonly released: boolean; readonly requiredLeft: number }>,
): Set<string> {
  const locked = new Set<string>();
  if (!sequential) return locked;
  let blocked = false;
  for (const topic of topics) {
    if (!topic.released) continue;
    if (blocked) locked.add(topic.id);
    else if (topic.requiredLeft > 0) blocked = true;
  }
  return locked;
}

// ── Score and grade ─────────────────────────────────────────────────────

/**
 * The course score, 0-100, or null when there is nothing graded yet.
 *
 *   quiz part    the best submitted attempt of every GRADED quiz, summed
 *                against the sum of their maximums (a quiz not attempted
 *                counts 0 of its maximum);
 *   coding part  the share of the course's coding problems solved.
 *
 * Combined by the course's quiz weight (the rest goes to coding). A course
 * with only one kind uses that kind alone, whatever the weight.
 */
export function courseScore(args: {
  readonly quizWeight: number;
  readonly quizzes: ReadonlyArray<{ readonly best: number | null; readonly max: number }>;
  readonly problems: ReadonlyArray<{ readonly solved: boolean }>;
}): number | null {
  const quizMax = args.quizzes.reduce((sum, q) => sum + Math.max(0, q.max), 0);
  const quizGot = args.quizzes.reduce((sum, q) => sum + Math.max(0, Math.min(q.best ?? 0, q.max)), 0);
  const quizPart = quizMax > 0 ? quizGot / quizMax : null;
  const codingPart = args.problems.length > 0 ? args.problems.filter((p) => p.solved).length / args.problems.length : null;
  let value: number;
  if (quizPart === null && codingPart === null) return null;
  if (quizPart === null) value = codingPart as number;
  else if (codingPart === null) value = quizPart;
  else {
    const w = Math.max(0, Math.min(100, args.quizWeight)) / 100;
    value = quizPart * w + codingPart * (1 - w);
  }
  return Math.round(value * 1000) / 10;
}

/** The grade scale: the college's ten-point letters, lowest mark first in each band. */
export const COURSE_GRADE_BANDS: ReadonlyArray<{ readonly grade: string; readonly from: number }> = Object.freeze([
  { grade: "O", from: 91 },
  { grade: "A+", from: 81 },
  { grade: "A", from: 71 },
  { grade: "B+", from: 61 },
  { grade: "B", from: 56 },
  { grade: "C", from: 50 },
  { grade: "U", from: 0 },
]);

/** The letter for a score, or null for no score. */
export function courseGrade(score: number | null): string | null {
  if (score === null) return null;
  for (const band of COURSE_GRADE_BANDS) {
    if (score >= band.from) return band.grade;
  }
  return "U";
}

/**
 * What a course does with letter grades.
 *
 *   OFF     it gives none; the score is only a score, and students see it;
 *   HIDDEN  it gives them, and students have not been shown them. The score
 *           is held back too: the scale is public, so it says the letter;
 *   SHOWN   staff published them. They go on following the student's work.
 */
export type CourseGradeState = "OFF" | "HIDDEN" | "SHOWN";

export function courseGradeState(course: { readonly gradesEnabled: boolean; readonly gradesPublishedAt: Date | null }): CourseGradeState {
  if (!course.gradesEnabled) return "OFF";
  return course.gradesPublishedAt === null ? "HIDDEN" : "SHOWN";
}

// ── Storage layout (shared by the web app and the converter) ────────────

/**
 * Where a material's files live under COURSE_FILES_DIR, as "/"-separated
 * keys (Node accepts "/" on every platform):
 *
 *   m/<materialId>/source             the upload, as the admin sent it
 *   m/<materialId>/pages/<n>.jpg      page n of a converted document
 *
 * The id is a cuid; anything else is refused before it is ever joined onto
 * a path, so a key can never climb out of the directory.
 */
export function isMaterialId(id: string): boolean {
  return /^[a-z0-9]{8,40}$/.test(id);
}

export function materialSourceKey(materialId: string): string {
  if (!isMaterialId(materialId)) throw new Error("Not a material id.");
  return `m/${materialId}/source`;
}

export function materialPagesKey(materialId: string): string {
  if (!isMaterialId(materialId)) throw new Error("Not a material id.");
  return `m/${materialId}/pages`;
}

export function materialPageKey(materialId: string, page: number): string {
  if (!Number.isInteger(page) || page < 1 || page > COURSE_MAX_PAGES) throw new Error("Not a page number.");
  return `${materialPagesKey(materialId)}/${page}.jpg`;
}

export function materialDirKey(materialId: string): string {
  if (!isMaterialId(materialId)) throw new Error("Not a material id.");
  return `m/${materialId}`;
}
