import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createPrismaClient } from "@recx/db";
import { RECONCILER_INTERVAL_MS, type SchedulerJobName } from "@recx/shared";
import { startMetricsServer, type MetricsServer } from "@recx/shared/metrics-server";
import { Redis } from "ioredis";
import pino from "pino";
import { describeDatabaseUrl, loadConfig, loadDevEnvFile, withSingleConnection } from "./config";
import { DailyChallengeJob } from "./daily-challenge";
import { AttemptSweepJob } from "./attempt-sweep";
import { IntegritySlaJob } from "./integrity-sla";
import { MockSweepJob } from "./mock-sweep";
import { AptitudeQuizSweepJob } from "./aptitude-quiz-sweep";
import { InactivitySweepJob } from "./inactivity-sweep";
import { ReadinessJob } from "./readiness";
import { ContestRankJob } from "./contest-rank";
import { GovernanceSweepJob } from "./governance";
import { recordJobStatus } from "./job-status";
import { LeaderboardFreezeJob } from "./leaderboard-freeze";
import { createMailTransport } from "./mail";
import { OutboxDrainJob } from "./outbox";
import { BullJudgeQueues } from "./queues";
import { runReconcilerTick, tickDidWork } from "./reconciler";
import { observeJudgeMetrics } from "./observe";
import { METRICS_CONTENT_TYPE, renderMetrics } from "./metrics";

/**
 * REC Code scheduler. Every RECONCILER_INTERVAL_MS one tick runs the judge
 * reconciler (submissions, runs and validation runs; node sweep and lane
 * hygiene), the RunRequest TTL and the retention purge — the last two
 * suspended while PlatformSetting `retention` holds `{ legalHold: true }`.
 * The same tick then runs the progress jobs — the daily challenge (a row for
 * each campus day) and the leaderboard freeze (snapshots of closed WEEK /
 * MONTH periods) — which cost nothing until there is work, and are each
 * isolated so one failing never stops the others. Later phases add the
 * dormancy sweep and the remaining retention purges (SubmissionSource
 * archival, proctoring evidence) to this same loop.
 *
 *   node dist/main.js            run until SIGTERM / SIGINT
 *   node dist/main.js --once     one tick, then exit (exit code 1 if it failed)
 *   node dist/main.js --dry-run  read and decide, write nothing to Postgres or Redis
 */

/** Hard stop if a graceful shutdown hangs (a wedged tick or connection). */
const SHUTDOWN_DEADLINE_MS = 30_000;
/** How long startup waits for Redis before ticking anyway (Postgres work does not need it). */
const REDIS_STARTUP_WAIT_MS = 5_000;
/** Redis reconnect errors repeat every second or two during an outage; log one per window. */
const REDIS_ERROR_LOG_WINDOW_MS = 60_000;

function parseFlags(): { once: boolean; dryRun: boolean } {
  try {
    const { values } = parseArgs({
      options: {
        once: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
      },
      strict: true,
    });
    return { once: values.once === true, dryRun: values["dry-run"] === true };
  } catch (err) {
    console.error(`${(err as Error).message}\nUsage: node dist/main.js [--once] [--dry-run]`);
    process.exit(2);
  }
}
const { once, dryRun } = parseFlags();

const envFile = loadDevEnvFile();
const config = loadConfig();
const log = pino({ name: "recx-scheduler", level: config.logLevel });

if (envFile) log.info({ envFile }, "loaded development environment file");
if (config.databaseUrlSource === "DATABASE_URL") {
  log.warn("DATABASE_URL_DIRECT is not set; using DATABASE_URL (accepted in development only)");
}
if (dryRun) log.info("dry run: decisions are logged, nothing is written to Postgres or Redis");

const db = createPrismaClient({ url: withSingleConnection(config.databaseUrl) });
const redis = new Redis(config.redisUrl, {
  // Fail fast while disconnected so a Redis outage never stalls a tick; the
  // rows stay QUEUED in Postgres and the next tick retries.
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  commandTimeout: 5_000,
});
let lastRedisErrorAt = 0;
redis.on("error", (err: Error) => {
  const now = Date.now();
  if (now - lastRedisErrorAt < REDIS_ERROR_LOG_WINDOW_MS) return;
  lastRedisErrorAt = now;
  log.warn({ err: err.message }, "redis connection error (enqueues are deferred until it recovers)");
});
redis.on("ready", () => {
  lastRedisErrorAt = 0;
  log.info("redis connected");
});
const queues = new BullJudgeQueues(redis, log);
const dailyChallenge = new DailyChallengeJob({ db, log, dryRun });
const leaderboardFreeze = new LeaderboardFreezeJob({ db, log, dryRun });
// Governance (Phase 4): the security-email outbox drain and the sweep that
// expires privileged requests and closes lapsed impersonations.
const mailTransport = createMailTransport(config.mail, log);
const outbox = new OutboxDrainJob({ db, log, dryRun, transport: mailTransport });
const governance = new GovernanceSweepJob({ db, log, dryRun });
// Contests (Phase 5): the only writer of ContestStanding.rank.
const contestRank = new ContestRankJob({ db, log, dryRun });
const attemptSweep = new AttemptSweepJob({ db, log, dryRun });
// Phase 6e: the review SLA and the appeal deadline, both student-favouring.
const integritySla = new IntegritySlaJob({ db, log, dryRun });
const mockSweep = new MockSweepJob({ db, log, dryRun });
const aptitudeQuizSweep = new AptitudeQuizSweepJob({ db, log, dryRun });
const inactivitySweep = new InactivitySweepJob({ db, log, dryRun, queues });
const readiness = new ReadinessJob({ db, log, dryRun });
log.info({ mailTransport: mailTransport.name }, "mail transport");

// ── Lifecycle ───────────────────────────────────────────────────────────

let stopping = false;
/**
 * The `/metrics` listener, or null when METRICS_PORT is 0 (Phase 10a).
 *
 * Module scope because `close()` has to shut it down, and null by default
 * because `--once` runs and tests must not open a socket or fail on a port
 * that is already taken.
 */
let metricsServer: MetricsServer | null = null;
const wake = new AbortController();

function requestStop(signal: NodeJS.Signals): void {
  if (stopping) {
    log.warn({ signal }, "second signal; exiting immediately");
    process.exit(1);
  }
  stopping = true;
  log.info({ signal }, "shutting down after the current tick");
  wake.abort();
  setTimeout(() => {
    log.error("graceful shutdown timed out; exiting");
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS).unref();
}
process.on("SIGTERM", requestStop);
process.on("SIGINT", requestStop);

async function waitForRedis(timeoutMs: number): Promise<void> {
  if (queues.ready()) return;
  const done = new AbortController();
  const finish = () => done.abort();
  redis.once("ready", finish);
  wake.signal.addEventListener("abort", finish, { once: true });
  await sleep(timeoutMs, undefined, { signal: done.signal }).catch(() => undefined);
  redis.off("ready", finish);
  wake.signal.removeEventListener("abort", finish);
  if (!queues.ready()) log.warn("redis not ready yet; ticking anyway (enqueues are deferred)");
}

/**
 * Run one job, isolated: a throw is logged and marks the tick failed, and
 * the job's status row (SchedulerJobStatus, read by /super/jobs) is
 * recorded either way, except in a dry run, which writes nothing.
 */
async function runJob(
  job: SchedulerJobName,
  fn: () => Promise<{ ok: boolean; report: unknown }>,
): Promise<boolean> {
  const startedAt = new Date();
  let ok = false;
  let report: unknown;
  let error: string | null = null;
  try {
    ({ ok, report } = await fn());
    if (!ok) error = "the job reported a failure (see the scheduler log)";
  } catch (err) {
    log.error({ err, job }, "scheduler job failed");
    error = err instanceof Error ? err.message : String(err);
  }
  try {
    await recordJobStatus(db, job, { startedAt, finishedAt: new Date(), ok, error, report }, dryRun);
  } catch (err) {
    log.warn({ err, job }, "could not record the job status");
  }
  return ok;
}

/** One tick, never throwing: a failed tick is logged and the next one retries. */
async function tick(): Promise<boolean> {
  const results: boolean[] = [];
  results.push(
    await runJob("reconciler", async () => {
      const report = await runReconcilerTick({ db, queues, log, dryRun });
      if (report.lock === "busy") log.debug("another scheduler instance holds the reconciler lock; skipped");
      else if (tickDidWork(report) || once) log.info({ report }, "reconciler tick");
      else log.debug({ report }, "reconciler tick");
      /**
       * Phase 10a. After the reconciler, so the depths published are the
       * ones left AFTER this tick dispatched — publishing first would report
       * a backlog the tick then cleared, and the two-minute alert would fire
       * on a queue that was already draining.
       *
       * It never throws (see observe.ts) and it runs even on a busy lock:
       * the other instance holds the reconciler, not the gauges, and a
       * scheduler that stopped publishing because a peer was mid-tick would
       * leave the dashboards blank for the duration.
       */
      await observeJudgeMetrics({ db, queues, log });
      return { ok: true, report };
    }),
  );
  // Progress jobs: idempotent inserts keyed by date / period, so they need no
  // instance lock; each logs its own work and backs off after a failure.
  const now = new Date();
  results.push(
    await runJob("dailyChallenge", async () => {
      const report = await dailyChallenge.tick(now);
      return { ok: !report.failed, report };
    }),
  );
  results.push(
    await runJob("leaderboardFreeze", async () => {
      const report = await leaderboardFreeze.tick(now);
      return { ok: !report.failed, report };
    }),
  );
  // Governance: SKIP LOCKED claims and conditional updates, safe with two instances.
  results.push(await runJob("outbox", async () => ({ ok: true, report: await outbox.tick() })));
  results.push(await runJob("governance", async () => ({ ok: true, report: await governance.tick() })));
  // Contests: idempotent "set rank to this value" writes, so it is safe
  // with two instances; the job itself holds the 15-second cadence.
  results.push(
    await runJob("contestRank", async () => {
      const report = await contestRank.tick(now);
      if (report.reranked > 0) log.info({ report }, "contest rank tick");
      return { ok: !report.failed, report };
    }),
  );
  // Assessments: auto-submit at the deadline and the 45-second presence
  // sweep. SKIP LOCKED claims and status-conditional writes, so it is safe
  // with two instances; the job itself holds the 15-second cadence.
  results.push(
    await runJob("attemptSweep", async () => {
      const report = await attemptSweep.tick(now);
      if (report.autoSubmitted > 0 || report.disconnected > 0) log.info({ report }, "attempt sweep tick");
      return { ok: !report.failed, report };
    }),
  );
  // Integrity: the 72-hour review SLA and the 7-day appeal deadline. Both
  // resolve in the student's favour, so a queue nobody staffed costs the
  // institution rather than someone's placement.
  results.push(
    await runJob("integritySla", async () => {
      const report = await integritySla.tick(now);
      if (report.autoCleared > 0 || report.appealsOverturned > 0) log.warn({ report }, "integrity SLA tick");
      return { ok: !report.failed, report };
    }),
  );
  // Aptitude: finalise a mock whose deadline has passed, and restate each
  // pattern's cohort statistics nightly. The first is what makes
  // AUTO_SUBMITTED reachable at all; the second is what decides whether the
  // mock XP percentile term is meaningful yet.
  results.push(
    await runJob("mockSweep", async () => {
      const report = await mockSweep.tick(now);
      if (report.autoSubmitted > 0 || report.patternsRestated > 0) log.info({ report }, "mock sweep tick");
      return { ok: !report.failed, report };
    }),
  );
  // Aptitude quizzes: hand in what ran out of time or was closed by staff.
  results.push(
    await runJob("aptitudeQuizSweep", async () => {
      const report = await aptitudeQuizSweep.tick(now);
      if (report.closed > 0) log.info({ report }, "aptitude quiz sweep tick");
      return { ok: !report.failed, report };
    }),
  );
  /**
   * Inactivity: the policy engine. It counts days against the calendar,
   * applies the holdbacks and either reports or acts.
   *
   * This comment used to say "a DRY RUN in this slice [...] it writes
   * nothing to User, AccountRestriction or AccountStatusEvent", which was
   * true of slice 8c and stopped being true in 8d — and a stale comment
   * about whether a job can restrict somebody's account is the worst place
   * in this file to have one. Unless the scheduler was started with
   * `--dry-run`, this job WRITES: one transaction per decision, carrying
   * `AccountStatusEvent`, `AccountRestriction`, `User.status`, a
   * `Notification` and an `AuditLog` row.
   *
   * `--dry-run` reports the same decisions and writes none of them, through
   * the same `evaluate()`, which is the only reason a dry run is worth
   * having. `docs/RUNBOOK.md` §2.13's inactivity section is the operator's
   * copy of this.
   */
  results.push(
    await runJob("inactivitySweep", async () => {
      const report = await inactivitySweep.tick(now);
      if (report.ran) log.info({ report: { ...report, sample: report.sample.length } }, "inactivity sweep tick");
      return { ok: !report.failed, report };
    }),
  );
  // Readiness, at 02:30 — AFTER the inactivity sweep at 02:00. The order
  // matters: consistency and lastActiveOn are read from ActivityDay, and a
  // readiness figure computed before the sweep had finished would be
  // computed against a cohort half of whose restrictions were a day stale.
  results.push(
    await runJob("readinessSnapshot", async () => {
      const report = await readiness.tick(now);
      if (report.ran) log.info({ report: { ...report, sample: report.sample.length } }, "readiness run");
      return { ok: !report.failed, report };
    }),
  );
  return results.every(Boolean);
}

async function close(): Promise<void> {
  /**
   * First, and here it costs nothing to do so: everything below is a
   * disconnect measured in milliseconds, with no drain to stay visible for.
   * (The judge worker closes its listener LAST, because its shutdown drains
   * running jobs and that is the window somebody is watching. Either way
   * `close()` drops keep-alive sockets rather than waiting on them, so a
   * scrape in flight never delays a shutdown.)
   */
  await metricsServer?.close();
  await queues.close();
  await redis.quit().catch(() => redis.disconnect());
  await db.$disconnect();
}

async function main(): Promise<void> {
  log.info(
    {
      intervalMs: RECONCILER_INTERVAL_MS,
      once,
      dryRun,
      database: describeDatabaseUrl(config.databaseUrl),
      databaseUrlFrom: config.databaseUrlSource,
    },
    "scheduler starting",
  );
  await waitForRedis(REDIS_STARTUP_WAIT_MS);

  /**
   * Not for `--once`: a single tick has nothing to scrape and would leave a
   * socket open past the process's useful life.
   */
  if (!once && config.metricsPort > 0) {
    metricsServer = await startMetricsServer({
      port: config.metricsPort,
      render: renderMetrics,
      contentType: METRICS_CONTENT_TYPE,
      onError: (err) => log.warn({ err }, "metrics listener error"),
    });
    log.info({ port: metricsServer?.port }, "serving /metrics on 127.0.0.1");
  }

  let ok = true;
  // The next tick starts only after the previous one has finished, so ticks
  // never overlap however long one takes.
  while (!stopping) {
    const startedAt = Date.now();
    ok = await tick();
    if (once) break;
    const remaining = RECONCILER_INTERVAL_MS - (Date.now() - startedAt);
    if (remaining > 0) await sleep(remaining, undefined, { signal: wake.signal }).catch(() => undefined);
  }

  await close();
  log.info("scheduler stopped");
  if (once && !ok) process.exitCode = 1;
}

main().catch(async (err: unknown) => {
  log.fatal({ err }, "scheduler crashed");
  await close().catch(() => undefined);
  process.exit(1);
});
