/**
 * Where sign-in may send someone back to, carried as `/login?next=…`.
 *
 * Safe Exam Browser opens a kiosk paper at its readiness page with an empty
 * cookie jar (`examSessionClearCookiesOnStart`), so the first thing it meets
 * is the sign-in page. Signing in used to land on the role's home: inside
 * SEB, with no address bar, the candidate then had to find the paper again.
 *
 * Sign-in never redirected to a URL from the request, and this keeps that
 * rule almost whole: the only destination accepted is an assessment's
 * readiness page, matched exactly. No other path, no query, no scheme, no
 * host, no `//`, no backslash and no encoded variant gets through, so the
 * parameter cannot be used to send anyone anywhere else (an open redirect).
 * The readiness page is also harmless to land on: it starts nothing and
 * signs nothing, and it guards itself like every other page.
 */

export const RETURN_PARAM = "next";

/** `/assessments/<slug>/readiness`, with the slug rule assessments are created under. */
const READINESS_PATH = /^\/assessments\/[a-z0-9]+(?:-[a-z0-9]+)*\/readiness$/;

/** The return path if it is one sign-in may honour, else null. */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  return READINESS_PATH.test(value) ? value : null;
}

/**
 * The sign-in page for someone who was asking for `requested` (a path,
 * possibly with a query). The query is dropped: a readiness page's only
 * query is a refusal code from a previous Start, which is stale by then.
 */
export function loginPathFor(requested: string | null | undefined): string {
  const path = typeof requested === "string" ? requested.split(/[?#]/, 1)[0] : null;
  const back = safeReturnPath(path);
  return back ? `/login?${RETURN_PARAM}=${encodeURIComponent(back)}` : "/login";
}
