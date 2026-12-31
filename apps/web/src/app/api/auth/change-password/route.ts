import { changePasswordWithCurrent } from "@/lib/auth/change-password";
import { passwordLoginPath } from "@/lib/auth/sign-in-method";
import { referenceId } from "@/lib/errors";
import { readFormBody, seeOther } from "@/lib/http/form-body";
import { isSameOrigin } from "@/lib/help/same-origin";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/change-password — the sign-in page's "Change your
 * password" form (2026-12-01; it replaces the emailed reset link, since this
 * deployment sends no mail).
 *
 * Success is `303 /login?reset=1`, the sign-in form with "your password is
 * set": every session of the account has just ended. A failure goes back to
 * the form with a CODE (lib/auth/change-password-errors.ts), never with the
 * identifier or anything else from the request.
 *
 * Unauthenticated by nature, like sign-in (PUBLIC_ROUTES, and exempt in
 * tests/repo/action-guards.test.ts): the current password IS the
 * credential. What stands in for a guard is the same-origin check, the body
 * cap, and the sign-in rate limits, which this route shares with sign-in.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return failed("cross-site");

  const form = await readFormBody(request);
  if (!form) return failed("identifier-missing");
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };

  try {
    const result = await changePasswordWithCurrent({
      identifier: field("identifier"),
      current: field("current"),
      next: field("next"),
      confirm: field("confirm"),
    });
    if (result.ok) return seeOther(`${await passwordLoginPath()}?reset=1`);
    return failed(result.failure);
  } catch (error) {
    const ref = referenceId();
    console.error(`[auth] unexpected password-change error (ref ${ref}):`, error);
    return failed("unavailable");
  }
}

function failed(code: string): Response {
  return seeOther(`/change-password?error=${encodeURIComponent(code)}`);
}
