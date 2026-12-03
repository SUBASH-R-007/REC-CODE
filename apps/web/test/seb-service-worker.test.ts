import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyRequest, isExamPath } from "@/components/pwa/sw-routes";

/**
 * Safe Exam Browser worked against `next dev` and failed against a
 * production build: inside SEB the readiness page still said "open this in
 * Safe Exam Browser". Only production registers the service worker, and SEB
 * adds its key headers (X-SafeExamBrowser-ConfigKeyHash / -RequestHash) only
 * to requests the browser window makes, never to a worker's own fetch. The
 * worker answered the readiness navigation by fetching it itself, so the
 * page arrived without the keys. Logged on 2026-12-02 from a real SEB 3.10:
 * `/assessments` (the window) carried both headers, the readiness page
 * fetched by the worker carried neither.
 */

// Run effects inline, so the component's effect can be driven without a DOM.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useEffect: (fn: () => void) => fn() }));

const WEB = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");
const ORIGIN = "https://code.rec.edu.in";

describe("the service worker leaves Safe Exam Browser's pages to the window", () => {
  it("never answers the readiness page, in any spelling", () => {
    for (const url of ["/assessments/p1/readiness", "/Assessments/p1/READINESS/", "/assessments/p1/%72eadiness"]) {
      expect(isExamPath(new URL(url, ORIGIN).pathname)).toBe(true);
      expect(
        classifyRequest({ url: ORIGIN + url, method: "GET", mode: "navigate", header: () => null }, ORIGIN),
      ).toBe("bypass");
    }
  });

  it("is never registered inside SEB", () => {
    const source = read("src/components/pwa/service-worker-registration.tsx");
    expect(source).toMatch(/\/\\bSEB\\\/\/\.test\(navigator\.userAgent\)/);
    expect(source).toMatch(/isExamPath\(pathname \?\? "\/"\) \|\| inKioskBrowser\(\)/);
  });

  it("the readiness page clears a worker an older build left in SEB, when SEB arrives without its keys", () => {
    const source = read("src/app/(exam)/assessments/[slug]/readiness/page.tsx");
    expect(source).toContain('const sebWithoutKeys = kiosk && !inSeb && /\\bSEB\\//.test(here.headers.get("user-agent") ?? "");');
    expect(source).toContain("{sebWithoutKeys ? <SebWorkerReset /> : null}");
  });
});

describe("SebWorkerReset", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stage(registrations: number, flag: string | null) {
    const unregister = vi.fn(async () => true);
    const reload = vi.fn();
    const store = new Map<string, string>(flag === null ? [] : [["recx-seb-worker-reset", flag]]);
    vi.stubGlobal("navigator", {
      serviceWorker: { getRegistrations: async () => Array.from({ length: registrations }, () => ({ unregister })) },
    });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    vi.stubGlobal("window", { location: { reload } });
    return { unregister, reload, store };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("removes every worker and reloads once", async () => {
    const { SebWorkerReset } = await import("@/components/exam/seb-worker-reset");
    const { unregister, reload, store } = stage(2, null);
    SebWorkerReset();
    await settle();
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(store.get("recx-seb-worker-reset")).toBe("1");
  });

  it("does not reload a second time, so a SEB set up without keys shows the panel instead of looping", async () => {
    const { SebWorkerReset } = await import("@/components/exam/seb-worker-reset");
    const { unregister, reload } = stage(1, "1");
    SebWorkerReset();
    await settle();
    expect(unregister).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does nothing when there is no worker to blame", async () => {
    const { SebWorkerReset } = await import("@/components/exam/seb-worker-reset");
    const { reload } = stage(0, null);
    SebWorkerReset();
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });
});
