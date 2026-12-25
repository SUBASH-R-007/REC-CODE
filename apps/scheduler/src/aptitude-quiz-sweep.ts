import type { Db } from "@recx/db";
import { closeDueAptitudeQuizAttempts } from "@recx/db/aptitude-quiz";
import type { Logger } from "pino";

/**
 * The aptitude quiz sweep (December 2026): hands in every attempt whose time
 * ran out, or whose quiz staff closed, with the answers saved by then. A
 * student who shut the laptop still gets their marks, and staff reading the
 * results are not left with attempts that never end.
 *
 * Safe with two schedulers: closing an attempt is conditional on it still
 * being open (packages/db/src/aptitude-quiz.ts).
 */
export const APTITUDE_QUIZ_SWEEP_BATCH = 200;

export class AptitudeQuizSweepJob {
  constructor(private readonly options: { readonly db: Db; readonly log: Logger; readonly dryRun: boolean }) {}

  async tick(now: Date): Promise<{ closed: number; failed: boolean }> {
    const { db, log, dryRun } = this.options;
    if (dryRun) return { closed: 0, failed: false };
    try {
      return { closed: await closeDueAptitudeQuizAttempts(db, { now, limit: APTITUDE_QUIZ_SWEEP_BATCH }), failed: false };
    } catch (cause) {
      log.error({ err: cause }, "aptitude quiz sweep tick failed");
      return { closed: 0, failed: true };
    }
  }
}
