import "server-only";
import {
  effectiveSignInMethod,
  parseSignInMethod,
  SIGN_IN_METHOD_SETTING_KEY,
  type SignInMethod,
} from "@recx/shared";
import { db } from "@/lib/db";
import { googleSetupState } from "@/lib/auth/google";
import { ValidationError } from "@/lib/errors";

/**
 * Which ways of signing in the super-admin has left open (December 2026):
 * password, Google, or both. The rules are `@recx/shared`'s
 * `google-sign-in.ts`.
 *
 * Read per sign-in and never cached: eight copies of the app run, and a door
 * that has been closed must be closed on all of them at once. It is one
 * lookup by primary key beside the account lookup every sign-in makes. A
 * read that fails throws, so the sign-in fails; it never opens a door.
 */
export async function signInMethod(): Promise<SignInMethod> {
  if (googleSetupState() !== "ready") return "PASSWORD";
  return effectiveSignInMethod(await storedSignInMethod(), true);
}

/**
 * Safe Exam Browser starts with no session and opens nothing but this site
 * (`packages/shared/src/seb-config.ts`), so nobody can reach Google's page
 * inside it. With "Google only", a paper or problem that needs it could be
 * opened by no student at all, so the two are refused together: here, for
 * whoever would put something into Safe Exam Browser, and in
 * `setSignInMethod` for the switch. REC Exam Browser is handed its session
 * and is not affected.
 */
export async function assertSafeExamBrowserCanSignIn(): Promise<void> {
  if ((await signInMethod()) !== "GOOGLE") return;
  throw new ValidationError(
    "Students sign in with Google only at the moment, and Google does not open in Safe Exam Browser. Use REC Exam Browser, or ask a super-admin to allow passwords again.",
  );
}

/** What is in Safe Exam Browser now: papers published or open and not over, and published problems. */
export async function safeExamBrowserInUse(now = new Date()): Promise<{ papers: number; problems: number }> {
  const [papers, problems] = await Promise.all([
    db.assessment.count({
      where: { proctorMode: "KIOSK_SEB", status: { in: ["PUBLISHED", "OPEN"] }, closesAt: { gt: now } },
    }),
    db.problem.count({ where: { lockdown: "SEB", status: "PUBLISHED" } }),
  ]);
  return { papers, problems };
}

/** The super-admin's choice as saved, whether or not Google works here. */
export async function storedSignInMethod(): Promise<SignInMethod> {
  const row = await db.platformSetting.findUnique({
    where: { key: SIGN_IN_METHOD_SETTING_KEY },
    select: { value: true },
  });
  return parseSignInMethod(row?.value);
}
