import { randomBytes } from "node:crypto";
import { Client, type ClientConfig } from "pg";
import { SQL_LIMITS, type SqlResultSet } from "@recx/shared";
import { InfraError } from "./errors";
import { engineVersionOf } from "./version";

/**
 * The sandbox: one ephemeral schema per case, and one connection as a role
 * with nothing to go back to (Phase 12k).
 *
 * **Why a schema per CASE and not per submission.** Two cases of one
 * problem can seed different rows, and a query that saw the previous case's
 * data would be judged against the wrong dataset. Creating a schema costs
 * a few milliseconds; `DROP SCHEMA … CASCADE` is complete, which a
 * transaction rollback is not (it leaves temp objects and session state
 * behind).
 *
 * **Why two connections rather than `SET ROLE`.** A single statement can
 * call `set_config('role', …)`, and a session whose `session_user` is the
 * schema's owner has something to go back to. The student's statement runs
 * on its own connection, authenticated as a role that owns nothing, can
 * create nothing, and is a member of nothing.
 *
 * **Why two roles per case, made for that case and dropped with it
 * (2026-12-02).** The judge runs several cases at once (one per slot, per
 * queue). When every case's schema was granted to one shared student role,
 * a statement on one case could read another live case's hidden dataset:
 * the catalogue names every `job_…` schema, `query_to_xml` runs dynamic
 * SQL inside one statement, and pg_stat_activity shows a session of the same
 * role the text of every other student's query. And the author's setup ran
 * on the owner connection, which in production was the cluster's bootstrap
 * superuser: COPY … TO PROGRAM, ALTER SYSTEM and cluster-wide GRANTs for
 * anybody who could write a test input. So each case now has:
 *
 *   - `job_<hex>`, which owns the case's schema and runs the author's setup
 *     on its own connection. It can create in that schema and nothing else:
 *     not a superuser, no CREATEROLE, no CREATEDB, a member of nothing.
 *   - `job_<hex>_r`, which runs the student's statement. It is granted
 *     USAGE on that one schema and SELECT on its tables, and nothing else.
 *
 * The owner connection (the judge's own role: CREATEROLE, not a superuser,
 * PostgreSQL 16 or later so CREATEROLE manages only the roles it made) only
 * makes and drops the two roles and the schema. Neither role can see
 * another case's tables or another session's query text, so concurrency no
 * longer matters (test/sandbox.db.test.ts runs two cases at once).
 *
 * **Why a fresh student connection per case.** Session state is the
 * "pooled warm container" mistake in another shape: a `SET`, a prepared
 * statement, an advisory lock or a temp table would outlive the case that
 * made it. One connection, one case, closed in a `finally`.
 *
 * **Why the extended protocol.** `client.query({ text, values: [] })`
 * sends Parse/Bind/Execute, and PostgreSQL refuses more than one command in
 * a prepared statement — so "one statement per submission" is enforced by
 * the server rather than by counting semicolons in the application.
 *
 * **Why nothing is sent on that connection afterwards.** The student's
 * statement is executed with a row limit, which makes it a portal; when
 * such a query errors, node-postgres can leave its queue waiting, and a
 * following `ROLLBACK` then never settles — a hang, not a rejection, which
 * no `catch` can see. There is nothing to roll back in a READ ONLY
 * transaction anyway: closing the socket is what ends it, and the backend
 * releases every lock as it goes. `endQuietly` closes with a deadline and
 * destroys the socket if even that does not return, so one stuck
 * connection cannot hold a job open.
 */

/** Every value arrives as the text PostgreSQL printed, or null. */
const TEXT_ONLY: ClientConfig["types"] = { getTypeParser: () => (value: string) => value };

export type QueryOutcome =
  | { kind: "ok"; result: SqlResultSet; ms: number }
  | { kind: "timeout"; ms: number }
  /** The server refused the statement: a write, a second command, a privilege. */
  | { kind: "refused"; message: string; code: string; ms: number }
  /** Any other SQL error: a syntax error, an unknown column, a division by zero. */
  | { kind: "error"; message: string; code: string; ms: number };

/**
 * PostgreSQL error codes that mean "the sandbox said no" rather than "your
 * query is wrong". Everything else is an `error`, and `judge.ts` is what
 * decides which of those is a CE and which an RE.
 *
 * 42601 (syntax_error) is NOT here: the one syntax error that is a refusal
 * is the multi-command one, and that is recognised by its message before
 * this set is consulted.
 */
const REFUSED_CODES = new Set([
  "25006", // read_only_sql_transaction
  "42501", // insufficient_privilege
  "0A000", // feature_not_supported (COPY … PROGRAM as a non-superuser)
]);

const MULTI_COMMAND = /cannot insert multiple commands into a prepared statement/i;

export interface SandboxOptions {
  ownerUrl: string;
  studentUrl: string;
  /** Pre-flight connection timeout, in ms. */
  connectTimeoutMs?: number;
}

export class SqlSandbox {
  constructor(private readonly options: SandboxOptions) {}

  private client(url: string): Client {
    return new Client({
      connectionString: url,
      types: TEXT_ONLY,
      application_name: "recx-sql-judge",
      connectionTimeoutMillis: this.options.connectTimeoutMs ?? 5_000,
      // The judge is the only thing talking to this cluster, and a job that
      // hangs on a socket is an infrastructure failure rather than a verdict.
      query_timeout: undefined,
      statement_timeout: undefined,
    } as ClientConfig);
  }

  /**
   * Drop every `job_…` schema left behind.
   *
   * One can only exist if a judge process died between creating a schema
   * and dropping it — and a leaked schema is a leaked dataset that the
   * student role was granted SELECT on. Run at boot, before the node takes
   * a job, and reported so a host that keeps leaking is visible.
   */
  async dropStaleSchemas(): Promise<string[]> {
    const owner = this.client(this.options.ownerUrl);
    await owner.connect().catch((error: unknown) => {
      throw new InfraError(`sandbox owner connection failed: ${message(error)}`, { cause: error });
    });
    try {
      const { rows } = await owner.query<{ nspname: string }>(
        "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'job\\_%' ESCAPE '\\'",
      );
      const dropped: string[] = [];
      for (const { nspname } of rows) {
        await owner.query(`DROP SCHEMA IF EXISTS ${quoteIdent(nspname)} CASCADE`);
        dropped.push(nspname);
      }
      // And the per-case roles of a case that never reached its teardown.
      const roles = await owner.query<{ rolname: string }>(
        "SELECT rolname FROM pg_roles WHERE rolname ~ '^job_[0-9a-f]{18}(_r)?$' ORDER BY rolname DESC",
      );
      for (const { rolname } of roles.rows) {
        await owner.query(`DROP OWNED BY ${quoteIdent(rolname)}`).catch(() => undefined);
        await owner.query(`DROP ROLE IF EXISTS ${quoteIdent(rolname)}`).catch(() => undefined);
      }
      return dropped;
    } finally {
      await endQuietly(owner);
    }
  }

  /** The sandbox cluster's version string, for the heartbeat. */
  async engineVersion(): Promise<string> {
    const owner = this.client(this.options.ownerUrl);
    await owner.connect();
    try {
      const { rows } = await owner.query<{ v: string }>("SELECT current_setting('server_version') AS v");
      return engineVersionOf(rows[0]?.v);
    } finally {
      await endQuietly(owner);
    }
  }

  /**
   * Run one case: create a schema, seed it as the owner, run the student's
   * statement as the student, and drop the schema whatever happens.
   */
  async runCase(input: { setup: string; source: string; maxRows?: number }): Promise<QueryOutcome> {
    const maxRows = input.maxRows ?? SQL_LIMITS.rows;
    if (input.setup.length > SQL_LIMITS.setupBytes) {
      throw new InfraError(`setup script is ${input.setup.length} bytes (limit ${SQL_LIMITS.setupBytes})`, {
        permanent: true,
      });
    }
    const schema = `job_${randomBytes(9).toString("hex")}`;
    const seeder: JobRole = { name: schema, password: randomBytes(24).toString("base64url") };
    const reader: JobRole = { name: `${schema}_r`, password: randomBytes(24).toString("base64url") };
    const owner = this.client(this.options.ownerUrl);
    await owner.connect().catch((error: unknown) => {
      throw new InfraError(`sandbox owner connection failed: ${message(error)}`, { cause: error });
    });

    try {
      await this.provision(owner, schema, seeder, reader);
      await this.seed(schema, seeder, reader, input.setup);
      return await this.runStudent(schema, reader, input.source, maxRows);
    } finally {
      // The schema and both roles go even if the student's statement left a
      // lock behind: a leaked schema is a leaked dataset, and the next job
      // must not see it. `IF EXISTS` so a failed create is not a second
      // error, and a lock_timeout so a drop can never be what blocks a judge.
      await owner.query("SET lock_timeout TO 5000").catch(() => undefined);
      await owner.query("SET statement_timeout TO 10000").catch(() => undefined);
      await dropJob(owner, schema);
      await endQuietly(owner);
    }
  }

  /**
   * The case's two roles and its schema, made by the owner connection.
   *
   * `createrole_self_grant` makes the owner a member of each role it creates
   * (SET and INHERIT), which is what lets it create the schema on the
   * seeder's behalf and drop all of it afterwards. Each role may log in only
   * until well after the case could still be running, with at most two
   * connections.
   */
  private async provision(owner: Client, schema: string, seeder: JobRole, reader: JobRole): Promise<void> {
    try {
      const { rows } = await owner.query<{ db: string }>("SELECT current_database() AS db");
      const database = quoteIdent(rows[0]?.db ?? "");
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      await owner.query("SET createrole_self_grant TO 'set, inherit'");
      for (const role of [seeder, reader]) {
        await owner.query(
          `CREATE ROLE ${quoteIdent(role.name)} WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 PASSWORD ${quoteLiteral(role.password)} VALID UNTIL ${quoteLiteral(until)}`,
        );
        await owner.query(`GRANT CONNECT ON DATABASE ${database} TO ${quoteIdent(role.name)}`);
      }
      await owner.query(`CREATE SCHEMA ${quoteIdent(schema)} AUTHORIZATION ${quoteIdent(seeder.name)}`);
    } catch (error) {
      // The cluster, not the case: retryable.
      throw new InfraError(`could not provision the case: ${message(error)}`, { cause: error });
    }
  }

  /**
   * Run the author's script inside the case's schema, as the case's own
   * seeder role, then let the reader see what it made and nothing else.
   */
  private async seed(schema: string, seeder: JobRole, reader: JobRole, setup: string): Promise<void> {
    const connection = this.client(this.urlFor(seeder));
    try {
      await connection.connect().catch((error: unknown) => {
        throw new InfraError(`sandbox seeder connection failed: ${message(error)}`, { cause: error });
      });
      try {
        // The author's script may be several statements, so it runs on the
        // simple protocol with the search_path pinned to the new schema —
        // an unqualified CREATE TABLE lands in the right place. It runs as a
        // role that can create in this schema and do nothing else.
        await connection.query(`SET search_path TO ${quoteIdent(schema)}`);
        await connection.query("SET statement_timeout TO 30000");
        await connection.query(setup);
        // The student may read what the setup made, and nothing else.
        await connection.query(`GRANT USAGE ON SCHEMA ${quoteIdent(schema)} TO ${quoteIdent(reader.name)}`);
        await connection.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${quoteIdent(schema)} TO ${quoteIdent(reader.name)}`);
      } catch (error) {
        // A setup script that does not run is the author's problem, not the
        // student's: no attempt can fix it, so the job is released permanently.
        throw new InfraError(`setup script failed: ${message(error)}`, { permanent: true, cause: error });
      }
    } finally {
      await endQuietly(connection);
    }
  }

  /** The student URL's host, port, database and TLS settings, signed in as one of the case's roles. */
  private urlFor(role: JobRole): string {
    const url = new URL(this.options.studentUrl);
    url.username = encodeURIComponent(role.name);
    url.password = encodeURIComponent(role.password);
    return url.toString();
  }

  /**
   * The student's statement, on its own connection, in a read-only
   * transaction, with the database holding the clock.
   */
  private async runStudent(schema: string, reader: JobRole, source: string, maxRows: number): Promise<QueryOutcome> {
    const student = this.client(this.urlFor(reader));
    await student.connect().catch((error: unknown) => {
      throw new InfraError(`sandbox student connection failed: ${message(error)}`, { cause: error });
    });

    const started = Date.now();
    let settled = false;
    try {
      // Every limit the database can hold, held by the database.
      await student.query(`SET statement_timeout TO ${SQL_LIMITS.statementTimeoutMs}`);
      await student.query("SET lock_timeout TO 2000");
      await student.query("SET idle_in_transaction_session_timeout TO 10000");
      await student.query("SET default_transaction_read_only TO on");
      // The case's schema, and NOT public: an unqualified name is the
      // dataset's, and nothing else is on the path.
      await student.query(`SET search_path TO ${quoteIdent(schema)}`);
      await student.query("BEGIN READ ONLY");

      const queryStarted = Date.now();
      const result = await student.query({
        text: source,
        // An empty parameter list is what makes this the EXTENDED protocol,
        // which is what refuses a second command.
        values: [],
        rowMode: "array",
        rows: maxRows + 1,
      } as never);
      const ms = Date.now() - queryStarted;

      settled = true;
      const rows = (result as unknown as { rows: Array<Array<string | null>> }).rows;
      const fields = (result as unknown as { fields: Array<{ name: string }> }).fields ?? [];
      if (rows.length > maxRows) {
        return { kind: "ok", ms, result: { columns: fields.map((f) => f.name), rows: rows.slice(0, maxRows), truncated: true } };
      }
      return { kind: "ok", ms, result: { columns: fields.map((f) => f.name), rows } };
    } catch (error) {
      const ms = Date.now() - started;
      const code = errorCode(error);
      const text = message(error);
      if (code === "57014") return { kind: "timeout", ms };
      if (MULTI_COMMAND.test(text)) {
        return { kind: "refused", code: code || "42601", ms, message: "One statement per submission.", };
      }
      if (REFUSED_CODES.has(code)) {
        return { kind: "refused", code, ms, message: sanitise(text, schema) };
      }
      return { kind: "error", code, ms, message: sanitise(text, schema) };
    } finally {
      // No ROLLBACK, by design (see the module header): the socket closing
      // is what ends the read-only transaction.
      void settled;
      await endQuietly(student);
    }
  }
}

/**
 * Close a connection, and do not wait forever for it.
 *
 * `end()` can fail to settle on a connection whose last query errored
 * mid-portal, and a judge that awaited that would stop taking jobs. After
 * the deadline the socket is destroyed, which the backend treats as the
 * client going away: the transaction rolls back and every lock is released.
 */
async function endQuietly(client: Client, deadlineMs = 3_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client.end().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          const socket = (client as unknown as { connection?: { stream?: { destroy?: () => void } } }).connection
            ?.stream;
          socket?.destroy?.();
          resolve();
        }, deadlineMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface JobRole {
  readonly name: string;
  readonly password: string;
}

/** A quoted identifier. The names here are generated, but quoting is the rule, not an exception. */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** A quoted string literal (CREATE ROLE takes no parameters). */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Drop a case: its schema, then what its roles still hold (the database
 * CONNECT grant), then the roles. Each step on its own, so one failure does
 * not leave the rest behind; the boot sweep catches what this cannot.
 */
async function dropJob(owner: Client, schema: string): Promise<void> {
  await owner.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`).catch(() => undefined);
  for (const role of [`${schema}_r`, schema]) {
    await owner.query(`DROP OWNED BY ${quoteIdent(role)}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${quoteIdent(role)}`).catch(() => undefined);
  }
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A database error, as a student may read it.
 *
 * The schema name is this job's and tells them nothing; a role name is the
 * sandbox's business. Both are replaced rather than hidden, so the sentence
 * still reads, and the whole thing is capped — an error message is not a
 * channel for the dataset.
 */
export function sanitise(text: string, schema: string): string {
  return text
    .replaceAll(`${schema}_r`, "the sandbox")
    .replaceAll(schema, "the dataset")
    .replace(/\bjob_[0-9a-f]{18}(?:_r)?\b/g, "another dataset")
    .replace(/\brecx_sql_[a-z0-9_]+\b/gi, "the sandbox")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}
