import { describe, expect, it } from "vitest";
import { forwardedMethod, forwardedPath, requestOrigin, requestUrlCandidates } from "@/lib/exam/request-url";

/**
 * The URL a browser asked for (lib/exam/request-url.ts). Both exam browsers
 * sign or hash it, and verifying against `request.url` refused genuine
 * browsers whenever Next had rewritten its host — `127.0.0.1` arriving as
 * `localhost` — which is the REC Exam Browser report this exists for.
 */

describe("requestUrlCandidates", () => {
  it("puts the host the browser used first, keeping path and query", () => {
    const request = new Request("http://localhost:3000/api/exam/a/run?x=1", { headers: { host: "127.0.0.1:3000" } });
    expect(requestUrlCandidates(request)).toEqual([
      "http://127.0.0.1:3000/api/exam/a/run?x=1",
      "http://localhost:3000/api/exam/a/run?x=1",
    ]);
  });

  it("prefers a proxy's forwarded host and scheme, and ends with APP_URL", () => {
    const request = new Request("http://10.0.0.5:3000/api/exam/a/hb", {
      headers: { host: "10.0.0.5:3000", "x-forwarded-host": "code.rec.edu.in", "x-forwarded-proto": "https" },
    });
    expect(requestUrlCandidates(request, "https://exam.rec.edu.in")).toEqual([
      "https://code.rec.edu.in/api/exam/a/hb",
      "https://10.0.0.5:3000/api/exam/a/hb",
      "http://10.0.0.5:3000/api/exam/a/hb",
      "https://exam.rec.edu.in/api/exam/a/hb",
    ]);
  });

  it("has no duplicates and tolerates a malformed host", () => {
    const request = new Request("http://localhost:3000/p", { headers: { host: "bad host" } });
    expect(requestUrlCandidates(request, "http://localhost:3000")).toEqual(["http://localhost:3000/p"]);
  });

  it("names the origin to write into a .seb file", () => {
    const request = new Request("http://localhost:3000/api/exam/seb-config/x", { headers: { host: "127.0.0.1:3000" } });
    expect(requestOrigin(request)).toBe("http://127.0.0.1:3000");
  });
});

describe("what the middleware forwards", () => {
  it("accepts a path and query, never a full or protocol-relative URL", () => {
    expect(forwardedPath(new Headers({ "x-recx-request-path": "/assessments/a/attempt?x=1" }))).toBe(
      "/assessments/a/attempt?x=1",
    );
    expect(forwardedPath(new Headers({ "x-recx-request-path": "//evil.example/x" }))).toBeNull();
    expect(forwardedPath(new Headers({ "x-recx-request-path": "https://evil.example/x" }))).toBeNull();
    expect(forwardedPath(new Headers())).toBeNull();
  });

  it("accepts only a plain method", () => {
    expect(forwardedMethod(new Headers({ "x-recx-request-method": "post" }))).toBe("POST");
    expect(forwardedMethod(new Headers({ "x-recx-request-method": "TRACE" }))).toBeNull();
  });
});
