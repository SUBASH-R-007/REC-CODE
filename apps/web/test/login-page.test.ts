import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The zero-JavaScript sign-in page (src/pages/login.tsx): its server props
 * (getServerSideProps) and its markup, rendered to static HTML — which is
 * all a student's browser ever gets for this page. Failure states must work
 * without script: the alert, aria-invalid only on the fields the error is
 * about, aria-describedby, and the autofocus target.
 */

const h = vi.hoisted(() => ({
  live: vi.fn(async (_token: string | undefined) => false),
  lms: vi.fn(() => false),
  method: vi.fn(async (): Promise<"PASSWORD" | "BOTH" | "GOOGLE"> => "PASSWORD"),
}));
vi.mock("@/lib/pages-server", () => ({
  hasLiveSession: h.live,
  brandForPages: vi.fn(),
  offersLmsSignIn: h.lms,
  offeredSignInMethod: h.method,
}));

const React = await import("react");
(globalThis as { React?: unknown }).React = React;
const { createElement } = React;
const { renderToStaticMarkup } = await import("react-dom/server");
const page = await import("@/pages/login");
const LoginPage = page.default;

type Props = Parameters<typeof LoginPage>[0];
const render = (props: Props) => renderToStaticMarkup(createElement(LoginPage, props));
const NONE: Props = { error: null, notice: null, identifier: "", invalid: [], focus: null, method: "PASSWORD", lms: false };

/** The opening tag of the input with this id. */
function input(html: string, id: string): string {
  const tag = html.match(new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`))?.[0];
  if (!tag) throw new Error(`no <input id="${id}">`);
  return tag;
}

beforeEach(() => {
  h.live.mockReset();
  h.live.mockResolvedValue(false);
  h.lms.mockReset();
  h.lms.mockReturnValue(false);
  h.method.mockReset();
  h.method.mockResolvedValue("PASSWORD");
});

describe("login page markup", () => {
  it("ships no script and posts a plain form", () => {
    expect(page.config).toEqual({ unstable_runtimeJS: false });
    const html = render(NONE);
    expect(html).not.toContain("<script");
    const formTag = html.match(/<form[^>]*>/)?.[0] ?? "";
    expect(formTag).toContain('method="post"');
    expect(formTag).toContain('action="/api/auth/login"');
    expect(input(html, "identifier")).toContain('name="identifier"');
    // HTML attribute names are case-insensitive; React writes some in camelCase.
    expect(input(html, "identifier")).toMatch(/autocomplete="username"/i);
    expect(input(html, "password")).toContain('type="password"');
    expect(input(html, "password")).toMatch(/autocomplete="current-password"/i);
    expect(html).toContain('<main id="main-content"');
  });

  it("with no error: no alert, nothing invalid or described, no autofocus", () => {
    const html = render(NONE);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("aria-describedby");
    expect(html).not.toContain("autofocus");
    expect(input(html, "identifier")).toContain('value=""');
  });

  it("a credential failure: the alert, both fields invalid and described by it, focus on the password", () => {
    const html = render({ error: "Roll number/email or password is incorrect.", notice: null, identifier: "2116231001001", invalid: ["identifier", "password"], focus: "password", method: "PASSWORD", lms: false });
    expect(html).toMatch(/<p id="login-error" role="alert"[^>]*>Roll number\/email or password is incorrect\.<\/p>/);
    for (const id of ["identifier", "password"]) {
      expect(input(html, id)).toContain('aria-invalid="true"');
      expect(input(html, id)).toContain('aria-describedby="login-error"');
    }
    expect(input(html, "password")).toContain('autofocus=""');
    expect(input(html, "identifier")).not.toContain("autofocus");
    expect(input(html, "identifier")).toContain('value="2116231001001"');
    expect(input(html, "password")).not.toMatch(/\bvalue=/);
  });

  it("a field error marks only that field invalid; both fields still point at the message", () => {
    const html = render({ error: "Enter your password.", notice: null, identifier: "2116231001001", invalid: ["password"], focus: "password", method: "PASSWORD", lms: false });
    expect(input(html, "password")).toContain('aria-invalid="true"');
    expect(input(html, "identifier")).not.toContain("aria-invalid");
    expect(input(html, "identifier")).toContain('aria-describedby="login-error"');
    expect(input(html, "password")).toContain('autofocus=""');
  });

  it("the echoed identifier is escaped", () => {
    const html = render({ error: "Enter your password.", notice: null, identifier: '"><script>alert(1)</script>', invalid: ["password"], focus: "password", method: "PASSWORD", lms: false });
    expect(html).not.toContain("<script>");
    expect(input(html, "identifier")).toContain('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
  });
});

/**
 * Signing in through REC Learning (Phase 16i). The button is drawn from
 * `offersLmsSignIn()`, which reads three environment names per request — so
 * the two things worth proving are that a deployment without them shows
 * nothing at all, and that the one with them offers a plain GET link rather
 * than anything needing script.
 */
describe("login page: the REC Learning link", () => {
  it("is absent when LMS sign-in is not configured", () => {
    const html = render(NONE);
    expect(html).not.toContain("REC Learning");
    expect(html).not.toContain("/api/auth/oidc/start");
  });

  it("is a plain GET anchor when it is, and the password form is still first", () => {
    const html = render({ ...NONE, lms: true });
    const anchor = html.match(/<a[^>]*href="\/api\/auth\/oidc\/start"[^>]*>/)?.[0] ?? "";
    expect(anchor, "an anchor, not a form or a button").not.toBe("");
    expect(anchor).toContain('rel="nofollow"');
    expect(html).toContain("Sign in with REC Learning");
    // Still no script, and the password form still comes first in the
    // document — a student who has a password must not have to read past
    // a second option to use it.
    expect(html).not.toContain("<script");
    expect(html.indexOf('action="/api/auth/login"')).toBeLessThan(html.indexOf('href="/api/auth/oidc/start"'));
  });

  it("an lms-* failure renders its sentence as the alert, with neither field marked invalid", () => {
    const html = render({
      ...NONE,
      lms: true,
      error: "Your REC Code account is not active. Ask your department, who can see why and can put it back.",
      focus: "identifier",
    });
    expect(html).toMatch(/<p id="login-error" role="alert"/);
    expect(html).not.toContain('aria-invalid');
  });
});

/** December 2026: what each of the super-admin's three choices draws. */
describe("login page: Google", () => {
  const START = "/api/auth/google/start";
  const details = (html: string) => html.match(/<details[^>]*>/)?.[0] ?? null;

  it("PASSWORD: no Google link anywhere", () => {
    expect(render(NONE)).not.toMatch(/google/i);
  });

  it("BOTH: a plain GET link first, then the password form, with no script", () => {
    const html = render({ ...NONE, method: "BOTH" });
    expect(html).toContain(`<a href="${START}" rel="nofollow"`);
    expect(html).toContain("Sign in with Google");
    expect(html.indexOf(START)).toBeLessThan(html.indexOf('action="/api/auth/login"'));
    expect(details(html)).toBeNull();
    expect(html).toContain("/change-password");
    expect(html).not.toContain("<script");
  });

  it("GOOGLE: Google and nothing else, with no sign of a super-admin's way in", () => {
    for (const props of [{}, { error: "That sign-in took too long.", atTop: true }, { inSeb: true }]) {
      const html = render({ ...NONE, method: "GOOGLE", ...props });
      expect(html).not.toMatch(/super-?admin|\/login\/super|<form|<details|type="password"|change-password|temporary password/i);
    }
    expect(render({ ...NONE, method: "GOOGLE" })).toContain(`<a href="${START}"`);
  });

  it("/login/super: the password form alone, which says where it was posted from", () => {
    const html = render({ ...NONE, method: "GOOGLE", superAdmin: true });
    expect(html).toContain("Super-admin sign-in");
    expect(html).toContain('action="/api/auth/login"');
    expect(html).toContain('<input type="hidden" name="door" value="super-admin"/>');
    expect(html).not.toContain(START);
    expect(html).not.toContain("<script");
    expect(render(NONE)).not.toContain('name="door"');
  });

  it("/login/super: only while Google is the only other way in, and its failures stay in its form", async () => {
    const door = await import("@/pages/login/super");
    expect(door.config).toEqual({ unstable_runtimeJS: false });
    const visit = (query: Record<string, string> = {}, cookies: Record<string, string> = {}) =>
      door.getServerSideProps({ req: { cookies, headers: {} }, res: { setHeader: () => undefined }, query } as never);
    for (const method of ["PASSWORD", "BOTH"] as const) {
      h.method.mockResolvedValue(method);
      expect(await visit({ error: "super-admin-failed" })).toEqual({ redirect: { destination: "/login", permanent: false } });
    }
    h.method.mockResolvedValue("GOOGLE");
    expect(await visit()).toMatchObject({ props: { superAdmin: true, method: "GOOGLE", error: null } });
    const failed = await visit({ error: "super-admin-failed" }, { recx_login_id: "2116" });
    expect(failed).toMatchObject({ props: { identifier: "2116", invalid: ["identifier", "password"], focus: "password" } });
    expect(failed).not.toHaveProperty("props.atTop");
    h.live.mockResolvedValue(true);
    expect(await visit()).toEqual({ redirect: { destination: "/", permanent: false } });
  });

  it("a Google message is drawn once, above both ways in, and points at no field", () => {
    const html = render({ ...NONE, method: "BOTH", error: "You did not finish.", atTop: true });
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf(START));
    expect(html).not.toContain("aria-describedby");
  });

  it("carries the exam page to the Google link, encoded", () => {
    const html = render({ ...NONE, method: "BOTH", returnTo: "/assessments/midsem/readiness" });
    expect(html).toContain(`href="${START}?next=%2Fassessments%2Fmidsem%2Freadiness"`);
  });

  const props = async (query: Record<string, string>, cookies: Record<string, string> = {}) => {
    const result = await page.getServerSideProps({
      req: { cookies, headers: {} },
      res: { setHeader: () => undefined },
      query,
    } as unknown as Parameters<typeof page.getServerSideProps>[0]);
    return (result as { props: Props }).props;
  };

  it("inside Safe Exam Browser: no Google or REC Learning link, and how to get in without them", () => {
    for (const method of ["BOTH", "GOOGLE"] as const) {
      const html = render({ ...NONE, method, lms: true, inSeb: true });
      expect(html).not.toContain(START);
      expect(html).not.toContain("/api/auth/oidc/start");
      expect(html).toContain("Google does not open in Safe Exam Browser.");
      expect(html).toContain("press “Open in Safe Exam Browser”");
      // With "Google only" there is no form to offer here either.
      expect(html.includes('action="/api/auth/login"')).toBe(method === "BOTH");
    }
    expect(render({ ...NONE, inSeb: true })).toBe(render(NONE));
  });

  it("server props: Safe Exam Browser is known by its user agent, and its refusals go to the top", async () => {
    const visit = async (userAgent: string, query: Record<string, string> = {}) =>
      page.getServerSideProps({
        req: { cookies: {}, headers: { "user-agent": userAgent } },
        res: { setHeader: () => undefined },
        query,
      } as never);
    const seb = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0 SEB/3.10.3";
    expect(await visit(seb)).toMatchObject({ props: { inSeb: true } });
    expect(await visit("Mozilla/5.0 Chrome/138.0.0.0")).not.toHaveProperty("props.inSeb");
    for (const error of ["seb-expired", "seb-only", "seb-settings"]) {
      expect(await visit(seb, { error })).toMatchObject({
        props: { atTop: true, invalid: [], focus: null, error: expect.stringContaining("Open in Safe Exam Browser") },
      });
    }
  });

  it("server props: with Google only, every refusal goes to the top", async () => {
    h.method.mockResolvedValue("GOOGLE");
    h.lms.mockReturnValue(true);
    expect(await props({ error: "google-wrong-account" })).toMatchObject({
      method: "GOOGLE",
      lms: false, // "Google only" closes the REC Learning door too
      atTop: true,
      invalid: [],
      focus: null,
    });
    // No form on this page for a message to belong to, and no word of another.
    for (const error of ["password-off", "rate-limited", "credentials"]) {
      const shown = await props({ error }, { recx_login_id: "2116" });
      expect(shown).toMatchObject({ atTop: true, invalid: [], focus: null });
      expect(shown.error).not.toMatch(/super-?admin/i);
      expect(shown).not.toHaveProperty("superAdmin");
    }
  });
});

describe("login getServerSideProps", () => {
  function context(cookies: Record<string, string>, query: Record<string, string | string[]>) {
    const headers: Record<string, string> = {};
    return {
      ctx: {
        req: { cookies, headers: {} },
        res: { setHeader: (name: string, value: string) => void (headers[name.toLowerCase()] = value) },
        query,
      } as unknown as Parameters<typeof page.getServerSideProps>[0],
      headers,
    };
  }

  it("a known code: the message, the carried identifier (then cleared), the fields and the focus", async () => {
    const { ctx, headers } = context({ recx_login_id: "2116231001001" }, { error: "credentials" });
    const result = await page.getServerSideProps(ctx);
    expect(result).toEqual({
      props: {
        error: "Roll number/email or password is incorrect.",
        notice: null,
        identifier: "2116231001001",
        invalid: ["identifier", "password"],
        focus: "password",
        method: "PASSWORD", lms: false,
      },
    });
    expect(headers["cache-control"]).toBe("private, no-store");
    expect(headers["set-cookie"]).toMatch(/^recx_login_id=; Path=\/login; Max-Age=0; HttpOnly; SameSite=Lax/);
  });

  it("an unknown code or a message in the URL renders the plain form", async () => {
    for (const error of ["<b>you have been hacked</b>", "toString", "Roll number/email or password is incorrect."]) {
      const { ctx } = context({ recx_login_id: "someone" }, { error });
      expect(await page.getServerSideProps(ctx)).toEqual({ props: { error: null, notice: null, identifier: "", invalid: [], focus: null, method: "PASSWORD", lms: false } });
    }
  });

  it("identifier-missing focuses the identifier; rate-limited and unavailable read their own parameters", async () => {
    expect(await page.getServerSideProps(context({}, { error: "identifier-missing" }).ctx)).toMatchObject({
      props: { invalid: ["identifier"], focus: "identifier" },
    });
    expect(await page.getServerSideProps(context({}, { error: "rate-limited", retry: "4" }).ctx)).toMatchObject({
      props: { error: expect.stringContaining("4 minutes"), invalid: [], focus: "identifier" },
    });
    expect(await page.getServerSideProps(context({}, { error: "unavailable", ref: "K7QM2X" }).ctx)).toMatchObject({
      props: { error: expect.stringContaining("K7QM2X") },
    });
  });

  it("lms is whatever offersLmsSignIn() answers, on both the plain and the failed path", async () => {
    h.lms.mockReturnValue(true);
    expect(await page.getServerSideProps(context({}, {}).ctx)).toMatchObject({ props: { lms: true } });
    expect(await page.getServerSideProps(context({}, { error: "lms-not-enrolled" }).ctx)).toMatchObject({
      props: { lms: true, error: expect.stringContaining("no REC Code account for you yet"), invalid: [] },
    });
  });

  it("an over-long carried identifier is cut to 254 characters", async () => {
    const { ctx } = context({ recx_login_id: "x".repeat(400) }, { error: "credentials" });
    const result = (await page.getServerSideProps(ctx)) as { props: { identifier: string } };
    expect(result.props.identifier).toHaveLength(254);
  });

  it("already signed in: redirected to / (which sends each role home)", async () => {
    h.live.mockResolvedValue(true);
    const { ctx } = context({ recx_session: "token" }, {});
    expect(await page.getServerSideProps(ctx)).toEqual({ redirect: { destination: "/", permanent: false } });
    expect(h.live).toHaveBeenCalledWith("token");
  });

  it("the session check failing still shows the form", async () => {
    h.live.mockRejectedValue(new Error("database down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { ctx } = context({ recx_session: "token" }, {});
    expect(await page.getServerSideProps(ctx)).toEqual({ props: { error: null, notice: null, identifier: "", invalid: [], focus: null, method: "PASSWORD", lms: false } });
    logged.mockRestore();
  });

  /**
   * Safe Exam Browser opens a kiosk paper at its readiness page with no
   * cookies, so the sign-in page is reached with `?next=` that page and
   * posts it back (lib/auth/return-path.ts). Nothing else is carried.
   */
  it("carries a readiness page through the form as a hidden field", async () => {
    const READINESS = "/assessments/cse-2027-midsem/readiness";
    const result = (await page.getServerSideProps(context({}, { next: READINESS }).ctx)) as { props: Props };
    expect(result.props.returnTo).toBe(READINESS);
    expect(render(result.props)).toContain(`<input type="hidden" name="next" value="${READINESS}"/>`);
  });

  it("drops any other `next`, and renders no hidden field", async () => {
    for (const next of ["https://evil.example/", "//evil.example", "/dashboard", "/assessments/x/attempt"]) {
      const result = (await page.getServerSideProps(context({}, { next }).ctx)) as { props: Props };
      expect(result.props).not.toHaveProperty("returnTo");
      expect(render(result.props)).not.toContain('name="next"');
    }
  });

  it("already signed in with a readiness page to go back to: straight there", async () => {
    h.live.mockResolvedValue(true);
    const { ctx } = context({ recx_session: "token" }, { next: "/assessments/p1/readiness" });
    expect(await page.getServerSideProps(ctx)).toEqual({ redirect: { destination: "/assessments/p1/readiness", permanent: false } });
  });
});
