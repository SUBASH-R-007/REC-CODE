import { questionSeed, xoshiro128ss } from "./exam-randomise";

/**
 * Question pools: one question number, several problems, one per candidate.
 *
 * A department setting a lab paper wants "Q2 is one of these three", so the
 * candidate at the next machine is not looking at the same problem. The
 * question (`AssessmentProblem`) keeps its number, points, language
 * narrowing and moderation; the pool is its own problem plus its
 * alternatives (`AssessmentProblemAlternative`). The draw happens once, when
 * the sitting starts, and is frozen into the layout as the question's
 * `problemVersionId` -- which is the field every exam route, the marking
 * and the script view already read.
 *
 * The rule the department asked for: **two candidates who start one after
 * the other never get the same problem** for a pooled question. Within that
 * rule the draw is random, from the attempt's own seed, so a disputed draw
 * can be re-derived from the stored seed and the predecessor's layout.
 *
 * Pure, so the rule is unit-testable without a database. The caller
 * (`startOrResumeAttempt`) supplies the predecessor and holds the lock that
 * makes "the previous candidate" mean one thing when two start at once.
 */

/**
 * Mixed into the attempt seed so a pool draw is a stream of its own: the
 * same `questionSeed(seed, position)` already orders that question's hidden
 * tests, and the two must not be correlated.
 */
const POOL_SALT = 0x5eed_9001;

export interface PooledQuestion {
  /** The AssessmentProblem row -- the question, not the problem. */
  readonly id: string;
  readonly position: number;
  /**
   * Every problem version the question may be drawn from, the question's
   * own first. A pool of one is an ordinary question.
   */
  readonly pool: readonly string[];
}

/**
 * Draw one version from a pool, avoiding `avoid` whenever the pool leaves
 * anything else to give.
 *
 * Duplicates in `pool` are ignored rather than weighted: the database
 * refuses a revision twice on one paper, and a caller that somehow passed
 * one must not make that problem twice as likely.
 */
export function drawFromPool(args: {
  readonly pool: readonly string[];
  readonly avoid?: readonly string[];
  readonly seed: number;
  readonly position: number;
}): string {
  const pool = [...new Set(args.pool)];
  if (pool.length === 0) throw new Error("a question pool cannot be empty");
  if (pool.length === 1) return pool[0]!;
  const avoid = new Set(args.avoid ?? []);
  const eligible = pool.filter((version) => !avoid.has(version));
  // Everything avoided can only happen when the caller avoids the whole
  // pool; the rule is then unsatisfiable and a candidate still needs a paper.
  const from = eligible.length > 0 ? eligible : pool;
  const random = xoshiro128ss(questionSeed((args.seed ^ POOL_SALT) >>> 0, args.position));
  return from[Math.floor(random() * from.length)]!;
}

/**
 * Draw a whole paper: question id → the version this candidate is given.
 *
 * `previous` is what the candidate who started immediately before this one
 * (in the same hall) was given, as question id → version, read from their
 * frozen layout. Null when this is the first sitting. A question they did
 * not have -- the paper changed between them, which a DRAFT can -- has
 * nothing to avoid.
 */
export function drawPaper(args: {
  readonly questions: readonly PooledQuestion[];
  readonly previous: ReadonlyMap<string, string> | null;
  readonly seed: number;
}): Map<string, string> {
  const drawn = new Map<string, string>();
  for (const question of args.questions) {
    const before = args.previous?.get(question.id);
    drawn.set(
      question.id,
      drawFromPool({
        pool: question.pool,
        avoid: before === undefined ? [] : [before],
        seed: args.seed,
        position: question.position,
      }),
    );
  }
  return drawn;
}

/** question id → version, from a layout's coding questions. */
export function drawnVersions(
  questions: ReadonlyArray<{ readonly questionId: string; readonly problemVersionId: string }>,
): Map<string, string> {
  return new Map(questions.map((question) => [question.questionId, question.problemVersionId]));
}

/**
 * Which problem one question asked ONE candidate, for the readers that mark
 * and show a finished paper.
 *
 * The layout says, and is believed: it is the frozen record of the draw.
 * Without a readable layout the question's pool is searched for a version
 * the candidate actually answered -- a pool's versions are unique to the
 * paper, so a submission against one of them can only belong to this
 * question -- and only then does it fall back to the question's own first
 * problem, which is every question that never had a pool.
 */
export function questionVersionFor(args: {
  readonly question: {
    readonly id: string;
    readonly problemVersionId: string;
    readonly alternatives?: ReadonlyArray<{ readonly problemVersionId: string }>;
  };
  readonly drawn: ReadonlyMap<string, string> | null;
  readonly answered: (problemVersionId: string) => boolean;
}): string {
  const laid = args.drawn?.get(args.question.id);
  if (laid !== undefined) return laid;
  const pool = [args.question.problemVersionId, ...(args.question.alternatives ?? []).map((a) => a.problemVersionId)];
  return pool.find((version) => args.answered(version)) ?? args.question.problemVersionId;
}
