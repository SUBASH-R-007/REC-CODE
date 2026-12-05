import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENFORCE_CONFIRMATION } from "@recx/shared";

/**
 * The inactivity rules as one switch (trial-run request): every live
 * policy's enforcement moves together, through the same immutable-version
 * redraft as the single switch.
 *
 * The real `setInactivityRulesEnabled`; faked: the database (an in-memory
 * table of policy versions), the super-admin guard, the audit log and the
 * client address. Faked rather than run against recx_test because the
 * switch moves EVERY live policy, and the scheduler's sweep suites keep
 * live policies of their own in the shared test database.
 */

interface Row {
  version: number;
  isActive: boolean;
  batchYear: number | null;
  departmentCode: string | null;
  nudgeAfterDays: number | null;
  warnAfterDays: number | null;
  softRestrictAfterDays: number | null;
  disableAfterDays: number | null;
  enforceEnabled: boolean;
  autoDisableEnabled: boolean;
  graceDays: number;
  countsAsActivity: unknown;
  minActivityPerDay: number;
  excludeNonWorkingDays: boolean;
  excludeApprovedLeave: boolean;
  notifyMentor: boolean;
  notifyParentEmail: boolean;
  createdById: string;
}

const h = vi.hoisted(() => ({ rows: [] as Row[], audits: [] as Record<string, unknown>[] }));

vi.mock("@/lib/db", () => {
  const table = {
    findMany: async ({ where }: { where: { isActive: boolean } }) =>
      h.rows.filter((row) => row.isActive === where.isActive).sort((a, b) => a.version - b.version),
    create: async ({ data }: { data: Omit<Row, "version"> }) => {
      const version = Math.max(0, ...h.rows.map((row) => row.version)) + 1;
      h.rows.push({ ...data, version });
      return { version };
    },
    update: async ({ where, data }: { where: { version: number }; data: Partial<Row> }) => {
      const row = h.rows.find((r) => r.version === where.version)!;
      Object.assign(row, data);
      return row;
    },
  };
  return {
    db: {
      inactivityPolicy: table,
      $transaction: async <T>(work: (tx: unknown) => Promise<T>) => {
        const before = structuredClone(h.rows);
        try {
          return await work({ inactivityPolicy: table });
        } catch (error) {
          h.rows = before;
          throw error;
        }
      },
    },
  };
});
vi.mock("@/lib/auth/guards", () => ({ requireSuperAdmin: async () => ({ id: "super-1", role: "SUPER_ADMIN" }) }));
vi.mock("@/lib/audit", () => ({ audit: async (entry: Record<string, unknown>) => void h.audits.push(entry) }));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => "ip-hash" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { setInactivityRulesEnabled } = await import("@/server/actions/super-inactivity");

const policy = (version: number, overrides: Partial<Row> = {}): Row => ({
  version,
  isActive: true,
  batchYear: null,
  departmentCode: null,
  nudgeAfterDays: 7,
  warnAfterDays: 14,
  softRestrictAfterDays: 28,
  disableAfterDays: null,
  enforceEnabled: false,
  autoDisableEnabled: false,
  graceDays: 3,
  countsAsActivity: { submission: true, solve: true, login: false, lesson: true },
  minActivityPerDay: 1,
  excludeNonWorkingDays: true,
  excludeApprovedLeave: true,
  notifyMentor: true,
  notifyParentEmail: false,
  createdById: "someone",
  ...overrides,
});

const live = () => h.rows.filter((row) => row.isActive);

beforeEach(() => {
  h.rows = [
    policy(1),
    policy(2, { batchYear: 2027, departmentCode: "CSE" }),
    policy(3, { isActive: false, enforceEnabled: true }),
  ];
  h.audits = [];
});

describe("turning the inactivity rules on and off as one switch", () => {
  it("ON needs the typed confirmation, and changes nothing without it", async () => {
    const result = await setInactivityRulesEnabled({ enabled: true, confirmation: "yes" });
    expect(result.ok).toBe(false);
    expect(live().every((row) => !row.enforceEnabled)).toBe(true);
    expect(h.audits).toHaveLength(0);
  });

  it("ON moves every live policy to an enforcing new version, keeping its scope and thresholds", async () => {
    const result = await setInactivityRulesEnabled({ enabled: true, confirmation: ENFORCE_CONFIRMATION });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const now = live();
    expect(now).toHaveLength(2);
    expect(now.every((row) => row.enforceEnabled)).toBe(true);
    expect(now.map((row) => `${row.batchYear ?? "all"}/${row.departmentCode ?? "all"}`).sort()).toEqual([
      "2027/CSE",
      "all/all",
    ]);
    expect(now.every((row) => row.softRestrictAfterDays === 28 && row.createdById === "super-1")).toBe(true);
    // The old versions stepped down; an inactive draft was not touched.
    expect(h.rows.find((row) => row.version === 1)!.isActive).toBe(false);
    expect(h.rows.find((row) => row.version === 3)!.isActive).toBe(false);
    expect(h.audits).toEqual([
      expect.objectContaining({ action: "inactivity.rules_switched", sensitivity: "SECURITY" }),
    ]);
  });

  it("OFF needs no confirmation and stops every live policy acting", async () => {
    await setInactivityRulesEnabled({ enabled: true, confirmation: ENFORCE_CONFIRMATION });
    const result = await setInactivityRulesEnabled({ enabled: false });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(live()).toHaveLength(2);
    expect(live().every((row) => !row.enforceEnabled)).toBe(true);
  });

  it("says so when there is nothing to change", async () => {
    const result = await setInactivityRulesEnabled({ enabled: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/already off/);
  });

  it("leaves a live policy with no thresholds alone when turning on", async () => {
    h.rows[1] = policy(2, {
      batchYear: 2027,
      departmentCode: "CSE",
      nudgeAfterDays: null,
      warnAfterDays: null,
      softRestrictAfterDays: null,
    });
    const result = await setInactivityRulesEnabled({ enabled: true, confirmation: ENFORCE_CONFIRMATION });
    expect(result.ok && result.data.changed).toHaveLength(1);
    expect(h.rows.find((row) => row.version === 2)!.enforceEnabled).toBe(false);
  });

  it("with no live policy, refuses rather than pretending", async () => {
    h.rows = [policy(1, { isActive: false })];
    const result = await setInactivityRulesEnabled({ enabled: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/No policy is live/);
  });
});
