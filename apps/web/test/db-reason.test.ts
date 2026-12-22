import { describe, expect, it } from "vitest";
import { databaseReason } from "@/lib/db-reason";

/**
 * A failed import row says WHY (December 2026). Prisma's messages begin with
 * a newline, so the first line -- which is all the importer used to keep --
 * was empty, and 311 rows read "The database refused this row:" and nothing
 * more. These are the shapes Prisma actually throws, abridged.
 */

const CHECK = 'new row for relation "AptitudeQuestion" violates check constraint "AptitudeQuestion_display_code_check"';

describe("databaseReason", () => {
  it("finds Postgres's own sentence in a ConnectorError", () => {
    const error = new Error(
      [
        "",
        "Invalid `tx.aptitudeQuestion.create()` invocation in",
        "/app/apps/web/.next/server/chunks/123.js:1:2345",
        "",
        "  1 import …",
        "→ 2 await tx.aptitudeQuestion.create(",
        "Error occurred during query execution:",
        'ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23514", message: "new row for relation \\"AptitudeQuestion\\" violates check constraint \\"AptitudeQuestion_display_code_check\\"", severity: "ERROR", detail: Some("Failing row contains (…)"), column: None, hint: None }), transient: false })',
      ].join("\n"),
    );
    expect(databaseReason(error)).toBe(CHECK);
  });

  it("finds it in a raw-query error", () => {
    const error = new Error(`\nInvalid \`prisma.$executeRaw()\` invocation:\n\n\nRaw query failed. Code: \`23514\`. Message: \`${CHECK}\``);
    expect(databaseReason(error)).toBe(CHECK);
  });

  it("falls back to the last line, never the empty first one", () => {
    const error = new Error(
      "\nInvalid `tx.aptitudeQuestion.create()` invocation in\n/app/x.js:1:2\n\n\nUnique constraint failed on the fields: (`contentHash`)",
    );
    expect(databaseReason(error)).toBe("Unique constraint failed on the fields: (`contentHash`)");
  });

  it("says something for anything thrown", () => {
    expect(databaseReason("plain string")).toBe("plain string");
    expect(databaseReason(new Error(""))).toBe("Error");
    expect(databaseReason(undefined)).toBe("undefined");
    expect(databaseReason(new Error("x".repeat(1_000))).length).toBe(300);
  });
});
