import { describe, expect, it } from "vitest";
import {
  effectiveSignInMethod,
  googleAcceptsAddress,
  googleEmail,
  googleSetup,
  parseGoogleDomains,
  parseSignInMethod,
  passwordSignInOpen,
} from "../src/google-sign-in";
import { authorizeUrl, idTokenClaimProblem } from "../src/oidc";

const COLLEGE = ["rajalakshmi.edu.in"];
const claims = (over: Record<string, unknown> = {}) => ({
  email: "asha@rajalakshmi.edu.in",
  email_verified: true,
  hd: "rajalakshmi.edu.in",
  ...over,
});

describe("googleEmail: what an email in a token proves", () => {
  it("accepts a verified address on the college's own Workspace, in lower case", () => {
    expect(googleEmail(claims({ email: "Asha@Rajalakshmi.EDU.in" }), COLLEGE)).toEqual({
      ok: true,
      email: "asha@rajalakshmi.edu.in",
    });
  });

  it("refuses a personal Google account made out of a college address: no hd", () => {
    expect(googleEmail(claims({ hd: undefined }), COLLEGE)).toEqual({ ok: false, problem: "not-a-college-account" });
  });

  it.each([
    ["another Workspace", { hd: "evil.example" }, "not-a-college-account"],
    ["hd that is not text", { hd: ["rajalakshmi.edu.in"] }, "not-a-college-account"],
    ["unverified", { email_verified: false }, "email-unverified"],
    ["verified as text", { email_verified: "true" }, "email-unverified"],
    ["verified missing", { email_verified: undefined }, "email-unverified"],
    ["another domain", { email: "asha@evil.example" }, "domain-not-allowed"],
    ["a subdomain", { email: "asha@x.rajalakshmi.edu.in" }, "domain-not-allowed"],
    ["a look-alike suffix", { email: "asha@evilrajalakshmi.edu.in" }, "domain-not-allowed"],
    ["gmail, not listed", { email: "asha@gmail.com", hd: undefined }, "domain-not-allowed"],
    ["no email", { email: undefined }, "email-missing"],
    ["two @", { email: "a@evil.example@rajalakshmi.edu.in" }, "email-missing"],
    ["a trailing newline", { email: "asha@rajalakshmi.edu.in\n" }, "email-missing"],
    ["a letter that lower-cases into ASCII", { email: "as\u212Aa@rajalakshmi.edu.in" }, "email-missing"],
    ["a non-ASCII look-alike", { email: "\u0430sha@rajalakshmi.edu.in" }, "email-missing"],
  ])("%s", (_name, over, problem) => {
    expect(googleEmail(claims(over), COLLEGE)).toEqual({ ok: false, problem });
  });

  it("accepts gmail.com without hd only when it is listed", () => {
    const gmail = claims({ email: "asha@gmail.com", hd: undefined });
    expect(googleEmail(gmail, [...COLLEGE, "gmail.com"])).toEqual({ ok: true, email: "asha@gmail.com" });
  });
});

describe("the super-admin's choice", () => {
  it("is PASSWORD for anything unreadable, and whenever Google is not set up", () => {
    for (const value of [null, undefined, "", "google", true, { method: "GOOGLE" }]) {
      expect(parseSignInMethod(value)).toBe("PASSWORD");
    }
    expect(parseSignInMethod("GOOGLE")).toBe("GOOGLE");
    expect(effectiveSignInMethod("GOOGLE", false)).toBe("PASSWORD");
    expect(effectiveSignInMethod("GOOGLE", true)).toBe("GOOGLE");
  });

  it("GOOGLE closes passwords for everyone but super-admins", () => {
    for (const role of ["STUDENT", "ADMIN", "TA_MENTOR", "PLACEMENT_OFFICER", null, undefined]) {
      expect(passwordSignInOpen("GOOGLE", role), String(role)).toBe(false);
      expect(passwordSignInOpen("BOTH", role)).toBe(true);
      expect(passwordSignInOpen("PASSWORD", role)).toBe(true);
    }
    expect(passwordSignInOpen("GOOGLE", "SUPER_ADMIN")).toBe(true);
  });
});

describe("setup", () => {
  it.each([
    ["https://code.rajalakshmi.edu.in", true],
    ["http://localhost:3000", true],
    ["http://127.0.0.1:3100", true],
    ["https://182.95.237.231", false],
    ["https://172.16.0.41", false],
    ["https://[2001:db8::1]", false],
    ["http://code.rajalakshmi.edu.in", false],
    ["https://recx", false],
    ["", false],
  ])("Google accepts %s: %s", (url, accepted) => {
    expect(googleAcceptsAddress(url)).toBe(accepted);
  });

  it("is missing without all three, address behind a bare IP, else ready", () => {
    const whole = {
      clientId: "id",
      clientSecret: "s",
      domains: "rajalakshmi.edu.in",
      appUrl: "https://code.rajalakshmi.edu.in",
    };
    expect(googleSetup(whole)).toBe("ready");
    expect(googleSetup({ ...whole, appUrl: "https://182.95.237.231" })).toBe("address");
    for (const key of ["clientId", "clientSecret", "domains"]) expect(googleSetup({ ...whole, [key]: " " })).toBe("missing");
  });

  it("parses a domain list, refusing the whole of a bad one", () => {
    expect(parseGoogleDomains(" Rajalakshmi.edu.in, gmail.com,gmail.com ")).toEqual(["rajalakshmi.edu.in", "gmail.com"]);
    for (const bad of ["", ",", "rajalakshmi.edu.in,*", "a b.com", "@x.com", null]) expect(parseGoogleDomains(bad)).toBeNull();
  });
});

describe("what Google needs of the shared flow", () => {
  it("accepts Google's second spelling of its issuer, and only when it is named", () => {
    const now = 1_800_000_000;
    const token = { iss: "accounts.google.com", sub: "1", aud: "id", exp: now + 60, iat: now, nonce: "n" };
    const input = { claims: token, issuer: "https://accounts.google.com", clientId: "id", nonce: "n", nowSeconds: now };
    expect(idTokenClaimProblem({ ...input, issuerAliases: ["accounts.google.com"] })).toBeNull();
    expect(idTokenClaimProblem(input)).toBe("issuer-mismatch");
  });

  it("sends the hd hint only when given one", () => {
    const base = {
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      clientId: "id",
      redirectUri: "https://code.example.edu/cb",
      state: "s",
      nonce: "n",
      codeChallenge: "c",
    };
    expect(new URL(authorizeUrl({ ...base, hostedDomain: "rajalakshmi.edu.in" })).searchParams.get("hd")).toBe("rajalakshmi.edu.in");
    expect(new URL(authorizeUrl(base)).searchParams.has("hd")).toBe(false);
  });
});
