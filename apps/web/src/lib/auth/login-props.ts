import type { GetServerSidePropsContext, GetServerSidePropsResult } from "next";
import type { SignInMethod } from "@recx/shared/google-sign-in";
import { LOGIN_IDENTIFIER_COOKIE } from "@/lib/auth/login-cookie";
import { PASSWORD_SET_NOTICE } from "@/lib/auth/reset-errors";
import { RETURN_PARAM, safeReturnPath } from "@/lib/auth/return-path";
import { SESSION_COOKIE } from "@/lib/auth/session-token";
import { signInErrorMessage } from "@/lib/auth/sign-in-errors";
import { hasLiveSession, offeredSignInMethod, offersLmsSignIn } from "@/lib/pages-server";

export type FieldName = "identifier" | "password";
export type LoginProps = {
  error: string | null;
  /** Draw the message above every way in, not inside the password form: it is not about that form. */
  atTop?: boolean;
  /** Shown after /reset-password set one (`?reset=1`): a success, not a failure. */
  notice: string | null;
  identifier: string;
  /** The fields the error is about (aria-invalid); credential errors name both — never which part was wrong. */
  invalid: FieldName[];
  /** Where focus starts after a failure: the field to fix. */
  focus: FieldName | null;
  /**
   * What the super-admin has left open (December 2026). With GOOGLE there is
   * no password form, except on /login/super.
   */
  method: SignInMethod;
  /**
   * Is LMS sign-in configured (Phase 16i)? Drawn from `process.env` per
   * request, so switching it on is a restart rather than a release — and
   * so the button is never offered by a deployment whose routes would
   * answer `?error=lms-off`.
   */
  lms: boolean;
  /**
   * The readiness page to go back to after signing in, when the sign-in
   * page was reached from one (lib/auth/return-path.ts) -- Safe Exam
   * Browser opens a paper there with no cookies. Null otherwise.
   */
  returnTo?: string | null;
  /**
   * Shown inside Safe Exam Browser, which opens this site and nothing else:
   * Google and REC Learning cannot load there, so they are not offered
   * (December 2026). Its own button signs people in without this page.
   */
  inSeb?: boolean;
  /** /login/super: the password form for super-admins, and nothing else. */
  superAdmin?: boolean;
};

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function fieldsFor(code: string, identifier: string): Pick<LoginProps, "invalid" | "focus"> {
  if (code.startsWith("identifier-")) return { invalid: ["identifier"], focus: "identifier" };
  // Google's and Safe Exam Browser's refusals are about no field here.
  if (code.startsWith("google-") || code.startsWith("seb-")) return { invalid: [], focus: null };
  if (code.startsWith("password-")) return { invalid: ["password"], focus: "password" };
  if (code === "credentials" || code === "super-admin-failed") {
    return { invalid: ["identifier", "password"], focus: identifier ? "password" : "identifier" };
  }
  return { invalid: [], focus: identifier ? "password" : "identifier" };
}

/**
 * The sign-in page's props, for /login ("everyone") and /login/super
 * ("super-admin").
 *
 * With "Google only" a password still opens super-admin accounts, as the way
 * back in if Google breaks. /login does not offer or mention it; the form is
 * on /login/super, whose address the settings screen and the runbook give.
 * With any other choice /login has the form, so /login/super goes there.
 */
export async function loginProps(
  { req, res, query }: GetServerSidePropsContext,
  door: "everyone" | "super-admin",
): Promise<GetServerSidePropsResult<LoginProps>> {
  res.setHeader("Cache-Control", "private, no-store");

  // Already signed in: "/" sends each role to its home. A database outage
  // still shows the form (signing in then answers "unavailable" with a
  // reference) rather than an error page.
  const token = req.cookies[SESSION_COOKIE];
  const signedIn = await hasLiveSession(token).catch((error: unknown) => {
    console.error("[auth] session check failed on /login:", error instanceof Error ? error.message : error);
    return false;
  });
  const returnTo = safeReturnPath(first(query[RETURN_PARAM]));
  if (signedIn) return { redirect: { destination: returnTo ?? "/", permanent: false } };
  const method = await offeredSignInMethod();
  const superAdmin = door === "super-admin";
  if (superAdmin && method !== "GOOGLE") return { redirect: { destination: "/login", permanent: false } };
  const back = {
    ...(superAdmin ? { superAdmin } : {}),
    // Only when there is somewhere to go back to.
    ...(returnTo ? { returnTo } : {}),
    ...(/\bSEB\//.test(req.headers["user-agent"] ?? "") ? { inSeb: true } : {}),
  };

  // The identifier typed before a failed attempt: read once, then cleared
  // (with the attributes POST /api/auth/login set it with).
  const carried = req.cookies[LOGIN_IDENTIFIER_COOKIE];
  if (carried !== undefined) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${LOGIN_IDENTIFIER_COOKIE}=; Path=/login; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
  }
  // A password was just set (POST /api/auth/reset-password lands here).
  const notice = first(query.reset) === "1" ? PASSWORD_SET_NOTICE : null;
  const code = first(query.error);
  const error = signInErrorMessage(code, first(query.retry), first(query.ref));
  // "Google only" closes the REC Learning door too.
  const lms = method !== "GOOGLE" && offersLmsSignIn();
  if (!error || !code) {
    return {
      props: { error: null, notice, identifier: "", invalid: [], focus: notice ? "identifier" : null, method, lms, ...back },
    };
  }
  const typed = (carried ?? "").slice(0, 254);
  const fields = fieldsFor(code, typed);
  // With "Google only", /login has no form for a message to belong to.
  const atTop = code.startsWith("google-") || code.startsWith("seb-") || (method === "GOOGLE" && !superAdmin);
  if (atTop) Object.assign(fields, { invalid: [], focus: null });
  return { props: { error, ...(atTop ? { atTop } : {}), notice, identifier: typed, ...fields, method, lms, ...back } };
}
