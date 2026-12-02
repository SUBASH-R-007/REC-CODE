import { describe, expect, it, vi } from "vitest";
import { loginPathFor, safeReturnPath } from "@/lib/auth/return-path";

/**
 * Where sign-in may send someone back to: an assessment's readiness page,
 * which is where Safe Exam Browser opens a kiosk paper with no cookies, and
 * nothing else. Sign-in otherwise never redirects to a URL from the request,
 * so this is the whole of the open-redirect surface and is tested as such.
 */

const h = vi.hoisted(() => ({ path: null as string | null }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(h.path === null ? {} : { "x-recx-request-path": h.path }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => null }));
vi.mock("@/lib/auth/second-factor", () => ({ mustEnrolSecondFactor: async () => false }));

describe("safeReturnPath", () => {
  it("accepts an assessment's readiness page, exactly", () => {
    expect(safeReturnPath("/assessments/cse-2027-midsem/readiness")).toBe("/assessments/cse-2027-midsem/readiness");
    expect(safeReturnPath("/assessments/p1/readiness")).toBe("/assessments/p1/readiness");
  });

  it.each([
    "https://evil.example/assessments/x/readiness",
    "//evil.example/assessments/x/readiness",
    "/\\evil.example/assessments/x/readiness",
    "/assessments/x/readiness/",
    "/assessments/x/readiness?a=1",
    "/assessments/x/readiness#top",
    "/assessments/x/../readiness",
    "/assessments/X/readiness",
    "/assessments/-x/readiness",
    "/assessments/x--y/readiness",
    "/assessments/x/attempt",
    "/assessments//readiness",
    "/assessments/%2e%2e/readiness",
    "/dashboard",
    "/",
    "",
    " /assessments/x/readiness",
    `/assessments/${"a".repeat(200)}/readiness`,
  ])("refuses %j", (value) => {
    expect(safeReturnPath(value)).toBeNull();
  });

  it("refuses anything that is not a string", () => {
    for (const value of [null, undefined, 42, ["/assessments/x/readiness"], { toString: () => "/assessments/x/readiness" }]) {
      expect(safeReturnPath(value)).toBeNull();
    }
  });
});

describe("loginPathFor", () => {
  it("carries a readiness page, without its stale query", () => {
    expect(loginPathFor("/assessments/p1/readiness?refused=seb_required")).toBe(
      "/login?next=%2Fassessments%2Fp1%2Freadiness",
    );
  });

  it("is plain /login for anything else", () => {
    for (const value of ["/dashboard", "/assessments/p1/attempt", "//evil.example", null, undefined]) {
      expect(loginPathFor(value)).toBe("/login");
    }
  });
});

describe("requireUser, signed out", () => {
  it("sends a readiness page to sign-in with the way back", async () => {
    const { requireUser } = await import("@/lib/auth/guards");
    h.path = "/assessments/p1/readiness";
    await expect(requireUser()).rejects.toThrow("REDIRECT /login?next=%2Fassessments%2Fp1%2Freadiness");
  });

  it("sends every other page to plain /login, as before", async () => {
    const { requireUser } = await import("@/lib/auth/guards");
    for (const path of ["/dashboard", "/admin", "/assessments/p1/attempt", null]) {
      h.path = path;
      await expect(requireUser()).rejects.toThrow(/^REDIRECT \/login$/);
    }
  });
});
