import { describe, expect, it } from "vitest";
import { SEB_CONFIG_TOKEN_TTL_MS, mintSebConfigToken, verifySebConfigToken } from "@/lib/exam/seb-config-link";

/**
 * The signed link Safe Exam Browser fetches the .seb file through. SEB
 * downloads it with no cookies, so before this token the "Open in Safe Exam
 * Browser" button was redirected to the sign-in page and never opened an
 * exam. These are the properties that make serving it without a session
 * safe: bound to one paper, short-lived, unforgeable without the secret.
 */

const secret = "s".repeat(48);
const now = 1_796_000_000_000;

describe("the .seb link token", () => {
  it("verifies for the paper it was minted for", () => {
    const token = mintSebConfigToken({ slug: "mid-sem", nowMs: now, secret });
    expect(verifySebConfigToken({ slug: "mid-sem", token, nowMs: now + 60_000, secret })).toBe(true);
  });

  it("does not open another paper", () => {
    const token = mintSebConfigToken({ slug: "mid-sem", nowMs: now, secret });
    expect(verifySebConfigToken({ slug: "end-sem", token, nowMs: now, secret })).toBe(false);
  });

  it("expires", () => {
    const token = mintSebConfigToken({ slug: "mid-sem", nowMs: now, secret });
    expect(verifySebConfigToken({ slug: "mid-sem", token, nowMs: now + SEB_CONFIG_TOKEN_TTL_MS, secret })).toBe(false);
  });

  it("cannot be minted without the secret, nor extended by editing its expiry", () => {
    const token = mintSebConfigToken({ slug: "mid-sem", nowMs: now, secret });
    expect(verifySebConfigToken({ slug: "mid-sem", token, nowMs: now, secret: "x".repeat(48) })).toBe(false);
    const [expires, mac] = token.split(".");
    const extended = `${Number(expires) + 1000}.${mac}`;
    expect(verifySebConfigToken({ slug: "mid-sem", token: extended, nowMs: now, secret })).toBe(false);
  });

  it("refuses an expiry further out than any minted one, even if it were signed", () => {
    const far = mintSebConfigToken({ slug: "mid-sem", nowMs: now + SEB_CONFIG_TOKEN_TTL_MS, secret });
    expect(verifySebConfigToken({ slug: "mid-sem", token: far, nowMs: now, secret })).toBe(false);
  });

  it.each([null, undefined, "", ".", "abc", "123.", ".abc", "12.abc", "x".repeat(300)])("refuses %j", (token) => {
    expect(verifySebConfigToken({ slug: "mid-sem", token, nowMs: now, secret })).toBe(false);
  });
});

describe("the .seb link token for a practice problem (December 2026)", () => {
  it("verifies for the problem it was minted for", () => {
    const token = mintSebConfigToken({ slug: "two-sum", nowMs: now, secret, kind: "problem" });
    expect(verifySebConfigToken({ slug: "two-sum", token, nowMs: now, secret, kind: "problem" })).toBe(true);
  });

  it("never opens a paper with the same slug, nor the other way round", () => {
    const forProblem = mintSebConfigToken({ slug: "two-sum", nowMs: now, secret, kind: "problem" });
    expect(verifySebConfigToken({ slug: "two-sum", token: forProblem, nowMs: now, secret })).toBe(false);
    const forPaper = mintSebConfigToken({ slug: "two-sum", nowMs: now, secret });
    expect(verifySebConfigToken({ slug: "two-sum", token: forPaper, nowMs: now, secret, kind: "problem" })).toBe(false);
  });
});
