/**
 * The super-admins' own sign-in page, used while everybody else signs in with
 * Google. The address is not a secret (this repository is public) and nothing
 * rests on it being one: only a super-admin's password works there. It keeps
 * the password form away from people it is not for. Dependency-free, because
 * the sign-in page imports it.
 */
export const SUPER_ADMIN_LOGIN_PATH = "/login/super";

/** The hidden field that page's form carries, so POST /api/auth/login knows where it came from. */
export const LOGIN_DOOR_FIELD = "door";
export const SUPER_ADMIN_DOOR = "super-admin";
