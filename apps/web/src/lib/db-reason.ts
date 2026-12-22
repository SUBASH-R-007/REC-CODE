/**
 * The reason a database write failed, in one line a person can act on.
 *
 * A Prisma error's message STARTS with a newline ("\nInvalid `tx.x.create()`
 * invocation in …"), so its first line is empty -- which is how every failed
 * row once read "The database refused this row:" and nothing more. The
 * reason is at the end: Postgres's own message for a check or trigger, or
 * Prisma's sentence for a unique or missing-row error.
 */
export function databaseReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, 300) || "unknown error";
  const lines = error.message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1) ?? error.name;
  // Postgres's own sentence, when there is one. Prisma carries it either as
  //   ConnectorError(... PostgresError { code: "23514", message: "new row ... \"x_check\"", ... })
  // or as
  //   Raw query failed. Code: `23514`. Message: `new row ... "x_check"`
  const connector = /PostgresError \{[^}]*?message: "((?:[^"\\]|\\.)*)"/.exec(error.message);
  if (connector) return connector[1]!.replace(/\\"/g, '"').slice(0, 300);
  const raw = /Message: `([^`]+)`/.exec(error.message);
  return (raw?.[1] ?? last).slice(0, 300);
}
