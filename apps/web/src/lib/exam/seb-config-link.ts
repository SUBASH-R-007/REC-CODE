import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * The signed link Safe Exam Browser fetches a paper's .seb file through.
 *
 * "Open in Safe Exam Browser" is a `seb://` / `sebs://` link: SEB itself
 * downloads the configuration, with a fresh HTTP client that carries none of
 * the browser's cookies (SafeExamBrowser.Configuration NetworkResourceLoader).
 * The route required a signed-in session, so SEB's request was redirected to
 * the sign-in page, SEB received HTML instead of a configuration, and the
 * button never opened the exam for anybody.
 *
 * So the readiness page — which IS signed in — mints a token into that link:
 * an HMAC over the paper's slug and an expiry. The route serves the file to
 * a request that carries a valid token for that slug, or to a signed-in
 * session, and to nothing else. What the token unlocks is exactly what the
 * session would have: a start URL and a list of browser settings, no
 * questions, answers or keys (the exposure sweep holds the file to that).
 *
 * Four hours, because a candidate may open the readiness page well before
 * the hall opens; reloading the page mints a fresh one.
 *
 * The secret is EXAM_BROWSER_SECRET under its own label, the key this
 * product already keeps for exam launch material; the label keeps a token
 * from ever meaning anything to the REC Exam Browser's sitting keys.
 */

export const SEB_CONFIG_TOKEN_PARAM = "t";
export const SEB_CONFIG_TOKEN_TTL_MS = 4 * 60 * 60 * 1000;
const LABEL = "recx-seb-config:v1";
/**
 * A practice problem's file (December 2026) under its own label, so a token
 * minted for a problem never opens a paper that happens to share its slug,
 * nor the other way round.
 */
const PROBLEM_LABEL = "recx-seb-problem-config:v1";

export type SebConfigTokenKind = "assessment" | "problem";

function mac(secret: string, slug: string, expiresAtMs: number, kind: SebConfigTokenKind = "assessment"): string {
  const label = kind === "problem" ? PROBLEM_LABEL : LABEL;
  return createHmac("sha256", secret).update(`${label}:${slug}:${expiresAtMs}`).digest("base64url");
}

/** `<expiresAtMs>.<mac>`; pure, for the tests. */
export function mintSebConfigToken(args: {
  slug: string;
  nowMs: number;
  secret: string;
  kind?: SebConfigTokenKind;
}): string {
  const expiresAtMs = args.nowMs + SEB_CONFIG_TOKEN_TTL_MS;
  return `${expiresAtMs}.${mac(args.secret, args.slug, expiresAtMs, args.kind)}`;
}

/** True only for an unexpired token minted for this slug with this secret. Pure. */
export function verifySebConfigToken(args: {
  slug: string;
  token: string | null | undefined;
  nowMs: number;
  secret: string;
  kind?: SebConfigTokenKind;
}): boolean {
  const token = args.token ?? "";
  const dot = token.indexOf(".");
  if (dot <= 0 || token.length > 200) return false;
  const expiresText = token.slice(0, dot);
  if (!/^\d{10,16}$/.test(expiresText)) return false;
  const expiresAtMs = Number(expiresText);
  // Expired, or further out than any token this code mints (a forged far
  // future expiry still needs the MAC, but there is no reason to accept it).
  if (expiresAtMs <= args.nowMs || expiresAtMs > args.nowMs + SEB_CONFIG_TOKEN_TTL_MS) return false;
  const presented = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(mac(args.secret, args.slug, expiresAtMs, args.kind));
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/** For the readiness page. */
export function sebConfigToken(slug: string): string {
  return mintSebConfigToken({ slug, nowMs: Date.now(), secret: env().EXAM_BROWSER_SECRET });
}

/** For the route. */
export function sebConfigTokenValid(slug: string, token: string | null): boolean {
  return verifySebConfigToken({ slug, token, nowMs: Date.now(), secret: env().EXAM_BROWSER_SECRET });
}

/** For a practice problem's gate page (December 2026). */
export function problemSebConfigToken(slug: string): string {
  return mintSebConfigToken({ slug, nowMs: Date.now(), secret: env().EXAM_BROWSER_SECRET, kind: "problem" });
}

/** For the problem's config route. */
export function problemSebConfigTokenValid(slug: string, token: string | null): boolean {
  return verifySebConfigToken({
    slug,
    token,
    nowMs: Date.now(),
    secret: env().EXAM_BROWSER_SECRET,
    kind: "problem",
  });
}
