/**
 * Why `/change-password` refused, as CODES in the query string, never as
 * text: the page maps a code to its words, so nothing a third party puts in
 * a link is echoed back to a visitor (the same rule as sign-in and the old
 * reset pages). Dependency-free, because the page imports it.
 */
export const CHANGE_PASSWORD_MESSAGES = {
  "identifier-missing": "Enter your roll number or college email.",
  "identifier-long": "That roll number or email is too long.",
  "current-missing": "Enter your current password.",
  /**
   * One message for an unknown account, an account with no password and a
   * wrong current password. Telling them apart would make this page a way
   * to find out who has an account here, exactly as sign-in would be.
   */
  credentials: "That roll number or email and current password do not match. Check both and try again.",
  /** With "Google only": one answer for everybody, right password or wrong (lib/auth/sign-in.ts). */
  "password-off":
    "That did not work. Passwords are only for super-admins at the moment. Everyone else signs in with Google and does not need one.",
  mismatch: "The two new passwords do not match.",
  weak: "Choose a longer new password: at least 10 characters, with a letter and a number.",
  same: "Choose a new password that is different from your current one.",
  /**
   * Only ever shown to somebody who has just proved the current password:
   * an account protected by a sign-in code must not have its password
   * changed by the password alone, or a stolen password could lock its
   * owner out.
   */
  "second-factor":
    "This account uses a sign-in code. Sign in with your password and code, then change your password from Profile → Settings.",
  inactive: "This account cannot sign in at the moment, so its password cannot be changed. Ask your department coordinator.",
  "rate-limited": "Too many attempts. Wait a few minutes, then try again.",
  "cross-site": "Please change your password from this page.",
  unavailable: "Something went wrong. Please try again.",
} as const;

export type ChangePasswordFailure = keyof typeof CHANGE_PASSWORD_MESSAGES;

export function changePasswordErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return Object.hasOwn(CHANGE_PASSWORD_MESSAGES, code) ? CHANGE_PASSWORD_MESSAGES[code as ChangePasswordFailure] : null;
}
