import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createPrismaClient } from "@recx/db";
import { hydrateFileBackedSecrets } from "@recx/shared/env-file";
import pino from "pino";
import { z } from "zod";
import { describeDatabaseUrl, loadDevEnvFile, withSingleConnection } from "../config";
import { claimNext, convertOne, failAbandoned, type QueueDeps } from "./queue";

/**
 * REC Code document converter (December 2026): its own service, from the
 * same image as the scheduler (`node apps/scheduler/dist/converter.js`, the
 * `converter` build stage, which adds LibreOffice and poppler).
 *
 * It takes one PENDING document at a time, renders it to page images under
 * COURSE_FILES_DIR/m/<id>/pages, and marks it READY with its page count; a
 * file that keeps failing is marked FAILED, with a message the admin sees
 * beside a "Try again" button. The queue itself is in queue.ts.
 *
 * It reads untrusted files, so the compose files run it on the database
 * network only, with a read-only root, its scratch in a tmpfs and no
 * secrets but the database URL.
 */

const shape = {
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL_DIRECT: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  COURSE_FILES_DIR: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CONVERTER_POLL_MS: z.coerce.number().int().min(500).max(600_000).default(5_000),
  CONVERTER_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(1_800_000).default(240_000),
  CONVERTER_LONGEST_EDGE: z.coerce.number().int().min(600).max(3_000).default(1_600),
  SOFFICE_BIN: z.string().min(1).default("soffice"),
  PDFTOPPM_BIN: z.string().min(1).default("pdftoppm"),
} as const;

const schema = z.object(shape);

function loadConverterConfig() {
  hydrateFileBackedSecrets(["DATABASE_URL_DIRECT", "DATABASE_URL"], process.env);
  const env = schema.parse(process.env);
  const databaseUrl = env.DATABASE_URL_DIRECT ?? env.DATABASE_URL;
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new Error("DATABASE_URL_DIRECT (or DATABASE_URL in development) must be a postgres:// URL.");
  }
  if (env.NODE_ENV === "production" && !env.COURSE_FILES_DIR?.trim()) {
    throw new Error("COURSE_FILES_DIR is required in production: the web app and the converter must share it.");
  }
  const root = env.COURSE_FILES_DIR?.trim() ? path.resolve(env.COURSE_FILES_DIR) : path.join(os.tmpdir(), "recx-course-files");
  return { ...env, databaseUrl, root };
}

const envFile = loadDevEnvFile();
const config = loadConverterConfig();
const log = pino({ name: "recx-converter", level: config.LOG_LEVEL });
const db = createPrismaClient({ url: withSingleConnection(config.databaseUrl) });

const deps: QueueDeps = {
  db,
  root: config.root,
  log,
  convert: {
    soffice: config.SOFFICE_BIN,
    pdftoppm: config.PDFTOPPM_BIN,
    timeoutMs: config.CONVERTER_TIMEOUT_MS,
    longestEdge: config.CONVERTER_LONGEST_EDGE,
  },
};

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    log.info({ signal }, "stopping after the current document");
  });
}

async function loop(): Promise<void> {
  log.info(
    { database: describeDatabaseUrl(config.databaseUrl), root: config.root, envFile, pollMs: config.CONVERTER_POLL_MS },
    "converter started",
  );
  await mkdir(config.root, { recursive: true });
  while (!stopping) {
    try {
      const abandoned = await failAbandoned(db);
      if (abandoned > 0) log.warn({ abandoned }, "documents marked failed after their last try was abandoned");
      const item = await claimNext(db);
      if (item) {
        await convertOne(deps, item);
        continue;
      }
    } catch (error) {
      log.error({ err: error }, "converter tick failed");
    }
    await sleep(config.CONVERTER_POLL_MS);
  }
  await db.$disconnect();
}

loop().then(
  () => process.exit(0),
  (error: unknown) => {
    log.fatal({ err: error }, "converter crashed");
    process.exit(1);
  },
);
