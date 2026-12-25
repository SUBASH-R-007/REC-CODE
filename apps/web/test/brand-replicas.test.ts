import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two web replicas, one theme row (2026-12-25). Each replica is a separate
 * copy of the module, as each production process has its own memory. Before,
 * the replica that did not handle a save kept the old colours for good.
 */
const h = vi.hoisted(() => ({ row: null as { palette: unknown; css: string } | null, down: false }));

vi.mock("server-only", () => ({}));
// Outside a React render cache() does not deduplicate; each call is a request.
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/db", () => ({
  db: {
    platformTheme: {
      findUnique: async () => {
        if (h.down) throw new Error("the database is down");
        return h.row;
      },
    },
  },
}));

const { deriveTheme } = await import("@recx/design/derive");
function themeRow(brandSeed: string) {
  const derived = deriveTheme({ presetKey: "custom", brandSeed, accentSeed: "#b45309", radius: "0.75rem" });
  if (!derived.ok) throw new Error(`${brandSeed} fails contrast`);
  return { palette: derived.palette, css: derived.css };
}
const TEAL = themeRow("#0f766e");
const SLATE = themeRow("#475569");

async function replica() {
  vi.resetModules();
  return (await import("@/lib/brand/theme")).getBrand;
}

describe("the brand on two replicas", () => {
  beforeEach(() => {
    h.row = TEAL;
    h.down = false;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("a change reaches both, whichever one handled the save", async () => {
    const [first, second] = [await replica(), await replica()];
    const teal = await first();
    expect(await second()).toEqual(teal);
    h.row = SLATE;
    const slate = await first();
    expect(slate).not.toEqual(teal);
    expect(await second()).toEqual(slate);
    h.row = TEAL;
    expect([await second(), await first()]).toEqual([teal, teal]);
  });

  it("keeps the last colours through a database outage, then picks up the saved ones", async () => {
    const getBrand = await replica();
    const teal = await getBrand();
    h.down = true;
    h.row = SLATE;
    expect(await getBrand()).toEqual(teal);
    h.down = false;
    expect(await getBrand()).not.toEqual(teal);
  });

  it("uses REC purple when nothing was ever read", async () => {
    h.down = true;
    const { FALLBACK_BRAND } = await import("@/lib/brand/brand-core");
    expect(await (await replica())()).toEqual(FALLBACK_BRAND);
  });
});
