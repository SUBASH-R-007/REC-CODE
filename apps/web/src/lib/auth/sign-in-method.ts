import "server-only";
import {
  effectiveSignInMethod,
  parseSignInMethod,
  SIGN_IN_METHOD_SETTING_KEY,
  type SignInMethod,
} from "@recx/shared";
import { db } from "@/lib/db";
import { googleSetupState } from "@/lib/auth/google";
import { SUPER_ADMIN_LOGIN_PATH } from "@/lib/auth/login-door";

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
 * Where somebody who has just set a password signs in with it. Never throws:
 * the password is already changed, and must not be reported as refused.
 */
export async function passwordLoginPath(): Promise<string> {
  const method = await signInMethod().catch(() => null);
  return method === "GOOGLE" ? SUPER_ADMIN_LOGIN_PATH : "/login";
}

/** The super-admin's choice as saved, whether or not Google works here. */
export async function storedSignInMethod(): Promise<SignInMethod> {
  const row = await db.platformSetting.findUnique({
    where: { key: SIGN_IN_METHOD_SETTING_KEY },
    select: { value: true },
  });
  return parseSignInMethod(row?.value);
}
