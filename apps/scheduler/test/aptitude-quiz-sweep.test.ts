import type { Db } from "@recx/db";
import { SCHEDULER_JOB_NAMES } from "@recx/shared";
import pino from "pino";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APTITUDE_QUIZ_SWEEP_BATCH, AptitudeQuizSweepJob } from "../src/aptitude-quiz-sweep";

/**
 * The aptitude quiz sweep (December 2026). What it closes, and with which
 * answers, is tested against a live database in
 * apps/web/test/aptitude-quiz.db.test.ts; this is the job around it.
 */

vi.mock("@recx/db/aptitude-quiz", () => ({ closeDueAptitudeQuizAttempts: vi.fn() }));
const close = vi.mocked((await import("@recx/db/aptitude-quiz")).closeDueAptitudeQuizAttempts);

const NOW = new Date("2026-12-25T12:00:00.000Z");
const db = {} as Db;
const job = (dryRun = false) => new AptitudeQuizSweepJob({ db, log: pino({ level: "silent" }), dryRun });

beforeEach(() => {
  close.mockReset();
});

describe("the aptitude quiz sweep", () => {
  it("is a job the ops page reports on", () => {
    expect(SCHEDULER_JOB_NAMES).toContain("aptitudeQuizSweep");
  });

  it("closes a bounded batch as of its own tick", async () => {
    close.mockResolvedValue(3);
    expect(await job().tick(NOW)).toEqual({ closed: 3, failed: false });
    expect(close).toHaveBeenCalledWith(db, { now: NOW, limit: APTITUDE_QUIZ_SWEEP_BATCH });
  });

  it("touches nothing on a dry run", async () => {
    expect(await job(true).tick(NOW)).toEqual({ closed: 0, failed: false });
    expect(close).not.toHaveBeenCalled();
  });

  it("reports a failure instead of stopping the scheduler", async () => {
    close.mockRejectedValue(new Error("the database went away"));
    expect(await job().tick(NOW)).toEqual({ closed: 0, failed: true });
  });
});
