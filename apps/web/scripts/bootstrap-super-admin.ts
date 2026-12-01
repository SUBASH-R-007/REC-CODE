/**
 * Create a super-admin on a platform that has fewer than two.
 *
 *   cd apps/web
 *   printf '%s\n' "$INITIAL_PASSWORD" | npx tsx --conditions=react-server \
 *     scripts/bootstrap-super-admin.ts <collegeId> <email> <firstName> <lastName>
 *
 * Why this exists: nothing in the application can create the FIRST account
 * that can sign in. The roster import creates students, `/super/roles`
 * grants a role to an account that already exists, and the only other code
 * that creates a SUPER_ADMIN is `scripts/seed.ts` — which is a development
 * tool that also writes demo accounts, demo content and dev judge nodes, and
 * must never be run against a production database. So a fresh deployment
 * had a sign-in page and nobody who could use it.
 *
 * Two, not one, because two-person approval of privileged operations
 * (`lib/privileged/`) needs a second super-admin to approve anything, so run
 * this twice on a fresh platform. A third is refused: by then the platform
 * has people who can grant the role in the app, where it is audited to an
 * actor rather than to a shell.
 *
 * The password is read from standard input, never from an argument or the
 * environment, so it does not land in shell history, `ps` or `docker
 * inspect`. It must meet the same rule as every other password here
 * (`passwordIssues`), and the account must replace it at first sign-in
 * (`mustChangePassword`), exactly as an admin-set initial password does
 * (Phase 11f). An admin is then asked to enrol a second factor if the
 * super-admin policy at /super/settings/policy requires one.
 *
 * --conditions=react-server: see scripts/seed.ts — the script reuses the
 * app's server-only modules (db, audit, password hashing).
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The number of super-admins this script will bring a platform up to, and no further. */
const BOOTSTRAP_LIMIT = 2;
const COLLEGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_PATTERN = /^\S(?:.{0,58}\S)?$/;
const USAGE = [
  "Usage (from apps/web; the initial password on standard input):",
  "  printf '%s\\n' \"$INITIAL_PASSWORD\" | npx tsx --conditions=react-server \\",
  "    scripts/bootstrap-super-admin.ts <collegeId> <email> <firstName> <lastName>",
].join("\n");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function requireReactServerCondition() {
  let resolved = "";
  try {
    resolved = import.meta.resolve("server-only");
  } catch {
    fail("Cannot resolve the server-only package. Run `npx pnpm@9.15.9 install` first.");
  }
  if (!resolved.endsWith("/empty.js")) fail(`This script needs the react-server condition.\n${USAGE}`);
}

/** The first line of standard input, without its line ending. Refuses a terminal: nothing would echo-hide it. */
function readPasswordFromStdin(): string {
  if (process.stdin.isTTY) {
    fail(`Pipe the initial password in on standard input rather than typing it here.\n${USAGE}`);
  }
  const firstLine = readFileSync(0, "utf8").split(/\r?\n/, 1)[0] ?? "";
  return firstLine;
}

async function main() {
  process.chdir(APP_ROOT);
  const envFile = path.join(APP_ROOT, ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  requireReactServerCondition();

  const [collegeId, email, firstName, lastName] = process.argv.slice(2);
  if (!collegeId || !COLLEGE_ID_PATTERN.test(collegeId)) {
    fail(`collegeId must be 3–40 letters, digits, '_' or '-' (a staff id such as RECSUPER01).\n${USAGE}`);
  }
  if (!email || !EMAIL_PATTERN.test(email)) fail(`A valid email address is required.\n${USAGE}`);
  if (!firstName || !NAME_PATTERN.test(firstName) || !lastName || !NAME_PATTERN.test(lastName)) {
    fail(`First and last name are required (1–60 characters each).\n${USAGE}`);
  }

  const password = readPasswordFromStdin();

  const [{ db }, { audit }, { hashPassword, passwordIssues }, { proposeHandle, handleBase }] = await Promise.all([
    import("../src/lib/db"),
    import("../src/lib/audit"),
    import("../src/lib/auth/password"),
    import("../src/lib/admin/roster-plan"),
  ]);

  const issues = passwordIssues(password);
  if (issues.length > 0) fail(`The initial password is too weak: ${issues.join(", ").toLowerCase()}.`);

  let operator = "unknown";
  try {
    operator = os.userInfo().username;
  } catch {
    // No passwd entry for this uid (containers); the audit row still records the action.
  }

  try {
    const active = await db.user.count({ where: { role: "SUPER_ADMIN", status: "ACTIVE" } });
    if (active >= BOOTSTRAP_LIMIT) {
      fail(
        `This platform already has ${active} active super-admins. Grant the role in the app instead ` +
          "(/super/roles), where the grant is audited to the person who made it.",
      );
    }
    const clash = await db.user.findFirst({
      where: { OR: [{ collegeId }, { email }] },
      select: { collegeId: true },
    });
    if (clash) fail(`An account with that collegeId or email already exists (${clash.collegeId}).`);

    const taken = new Set(
      (
        await db.user.findMany({
          where: { handle: { startsWith: handleBase(firstName, lastName) } },
          select: { handle: true },
        })
      ).map((row) => row.handle),
    );
    const passwordHash = await hashPassword(password);

    const created = await db.user.create({
      data: {
        collegeId,
        email,
        firstName,
        lastName,
        handle: proposeHandle(firstName, lastName, taken),
        role: "SUPER_ADMIN",
        status: "ACTIVE",
        passwordHash,
        // Replaced at first sign-in; the CHECK on User refuses the flag without a hash.
        mustChangePassword: true,
        batchYear: null,
        departmentCode: null,
        section: null,
      },
      select: { id: true, handle: true },
    });
    await audit({
      actorId: null,
      action: "bootstrap.super_admin.created",
      entityType: "User",
      entityId: created.id,
      targetUserId: created.id,
      sensitivity: "SECURITY",
      metadata: { collegeId, via: "cli", operator, superAdminsBefore: active },
    });
    console.log(`Super-admin ${collegeId} created (${active + 1} of ${BOOTSTRAP_LIMIT} the bootstrap allows).`);
    console.log("Sign in with the college id and the initial password; the first sign-in asks for a new password.");
    if (active + 1 < BOOTSTRAP_LIMIT) {
      console.log("Create a second one the same way: two-person approval of privileged operations needs two.");
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("bootstrap-super-admin failed:", error);
  process.exit(1);
});
