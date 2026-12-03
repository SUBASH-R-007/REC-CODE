import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STUDENT_SECTIONS, hiddenRoutePrefixes, type StudentSectionKey } from "@recx/shared";

/**
 * Student tabs a super-admin can switch off (/super/settings/tabs; registry in
 * packages/shared/src/student-tabs.ts): the shell's navigation filtering, the
 * section guards (a hidden section is 404 for a student and untouched for
 * staff), the student actions that refuse, and the settings action itself.
 */

const h = vi.hoisted(() => ({
  user: null as { id: string; role: string; mustChangePassword?: boolean } | null,
  stored: undefined as unknown,
  upserts: [] as Array<Record<string, unknown>>,
  audit: vi.fn(),
  revalidatePath: vi.fn(),
}));

class NotFoundSentinel extends Error {}
class RedirectSentinel extends Error {}

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFoundSentinel("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new RedirectSentinel(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath, revalidateTag: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => h.user }));
vi.mock("@/lib/db", () => {
  const platformSetting = {
    findUnique: async () => (h.stored === undefined ? null : { value: h.stored }),
    upsert: async (args: Record<string, unknown>) => {
      h.upserts.push(args);
      return {};
    },
  };
  const tx = { $executeRaw: async () => 0, platformSetting };
  return { db: { platformSetting, $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => "iphash" }));

const { DASHBOARD_ITEM, MOBILE_NAV, NAV_GROUPS, allNavItems, isHiddenHref, navFor } = await import("@/components/shell/nav");
const tabs = await import("@/lib/student-tabs");
const { setStudentTabs } = await import("@/server/actions/super-student-tabs");

const SRC = path.resolve(__dirname, "../src");
const STUDENT_APP = path.join(SRC, "app/(student)");
const REASON = "Aptitude is not part of this term's plan";

beforeEach(() => {
  h.user = null;
  h.stored = undefined;
  h.upserts.length = 0;
  h.audit.mockClear();
  h.revalidatePath.mockClear();
});

describe("shell navigation with hidden sections", () => {
  it("changes nothing when nothing is hidden", () => {
    const nav = navFor([]);
    expect(nav.groups.map((g) => g.items.map((i) => i.href))).toEqual(NAV_GROUPS.map((g) => g.items.map((i) => i.href)));
    expect(nav.mobile).toEqual([...MOBILE_NAV]);
    expect(nav.all).toEqual(allNavItems());
  });

  it("drops the hidden sections from the sidebar, bottom bar and palette list", () => {
    const nav = navFor(hiddenRoutePrefixes(["aptitude", "leaderboard", "sheets"]));
    const sidebar = nav.groups.flatMap((g) => g.items.map((i) => i.href));
    expect(sidebar).not.toContain("/aptitude");
    expect(sidebar).not.toContain("/leaderboard");
    expect(sidebar).not.toContain("/sheets");
    expect(sidebar).toContain("/assessments");
    expect(sidebar).toContain("/problems");
    expect(nav.mobile.map((i) => i.href)).toEqual(["/dashboard", "/problems", "/profile"]);
    expect(nav.all.map((i) => i.href)).not.toContain("/aptitude");
    expect(nav.all.map((i) => i.href)).toContain(DASHBOARD_ITEM.href);
  });

  it("hiding Problems drops Problems and every section that needs it; Assessments stays", async () => {
    h.stored = { hidden: ["problems"] };
    const nav = navFor(await tabs.hiddenPrefixesFor({ role: "STUDENT" }));
    const all = nav.all.map((i) => i.href);
    for (const href of ["/problems", "/contests", "/sheets", "/learn", "/revision", "/bookmarks"]) expect(all, href).not.toContain(href);
    for (const href of ["/dashboard", "/assessments", "/aptitude", "/leaderboard", "/profile"]) expect(all, href).toContain(href);
    expect(nav.mobile.map((i) => i.href)).not.toContain("/problems");
  });

  it("drops a group that has nothing left", () => {
    const nav = navFor(hiddenRoutePrefixes(["contests", "leaderboard"]));
    expect(nav.groups.map((g) => g.id)).toEqual(["practice", "assess", "me"]);
  });

  it("every nav entry in a toggleable section is covered by that section's routes", () => {
    for (const s of STUDENT_SECTIONS) {
      const covered = allNavItems().filter((i) => isHiddenHref(i.href, s.routes));
      expect(covered.length, s.key).toBeGreaterThan(0);
    }
    // ...and the always-on ones by none.
    const all = STUDENT_SECTIONS.flatMap((s) => [...s.routes]);
    for (const href of ["/dashboard", "/assessments", "/profile", "/notifications", "/help", "/judge", "/accessibility"]) {
      expect(isHiddenHref(href, all), href).toBe(false);
    }
  });
});

describe("section layouts", () => {
  it.each(STUDENT_SECTIONS.map((s) => [s.key, s.routes]))("%s has a guarded layout for each route", (key, routes) => {
    for (const route of routes as readonly string[]) {
      const file = path.join(STUDENT_APP, route, "layout.tsx");
      expect(existsSync(file), `${file} exists`).toBe(true);
      expect(readFileSync(file, "utf8")).toContain(`await requireStudentSectionPage("${key}")`);
      expect(existsSync(path.join(STUDENT_APP, route, "page.tsx")), `${route} has a page`).toBe(true);
    }
  });
});

/**
 * Every page under a section calls the guard itself. A layout guard alone is
 * not enough: an RSC request whose router state already holds the section
 * layout (a client navigation inside the section, or a crafted
 * Next-Router-State-Tree) re-renders only the page, so the layout never runs.
 */
describe("section pages", () => {
  const pagesUnder = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? pagesUnder(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : [],
    );

  it.each(STUDENT_SECTIONS.map((s) => [s.key, s.routes]))("every %s page calls the section guard before anything else", (key, routes) => {
    for (const route of routes as readonly string[]) {
      const pages = pagesUnder(path.join(STUDENT_APP, route));
      expect(pages.length).toBeGreaterThan(0);
      for (const file of pages) {
        const source = readFileSync(file, "utf8");
        const body = source.slice(source.indexOf("export default async function"));
        expect(body, `${file} is an async page`).not.toBe("");
        const guard = body.indexOf(`await requireStudentSectionPage("${key}")`);
        expect(guard, `${file} calls requireStudentSectionPage("${key}")`).toBeGreaterThan(-1);
        // Nothing but reading params may run before it: no requireUser, no query.
        const before = body.slice(body.indexOf("{", body.indexOf(")")), guard);
        expect(before, `${file}: only params are read before the guard`).not.toMatch(/requireUser|get[A-Z]\w*\(|db\./);
      }
    }
  });
});

describe("requireStudentSectionPage", () => {
  it("answers 404 to a student when the section is hidden", async () => {
    h.user = { id: "s1", role: "STUDENT" };
    h.stored = { hidden: ["aptitude"] };
    await expect(tabs.requireStudentSectionPage("aptitude")).rejects.toBeInstanceOf(NotFoundSentinel);
    await expect(tabs.requireStudentSectionPage("contests")).resolves.toMatchObject({ id: "s1" });
  });

  it("hiding Problems answers 404 for Problems, Contests, Sheets, Learn, Revision and Bookmarks, not for the others", async () => {
    h.user = { id: "s1", role: "STUDENT" };
    h.stored = { hidden: ["problems"] };
    for (const key of ["problems", "contests", "sheets", "learn", "revision", "bookmarks"] as const) {
      await expect(tabs.requireStudentSectionPage(key), key).rejects.toBeInstanceOf(NotFoundSentinel);
    }
    for (const key of ["aptitude", "leaderboard", "notes", "placement"] as const) {
      await expect(tabs.requireStudentSectionPage(key), key).resolves.toMatchObject({ id: "s1" });
    }
    // Staff still see all of it.
    h.user = { id: "a1", role: "ADMIN" };
    await expect(tabs.requireStudentSectionPage("contests")).resolves.toMatchObject({ id: "a1" });
  });

  it.each(["ADMIN", "SUPER_ADMIN", "TA_MENTOR", "PLACEMENT_OFFICER"])("leaves %s alone", async (role) => {
    h.user = { id: "u1", role };
    h.stored = { hidden: ["aptitude"] };
    await expect(tabs.requireStudentSectionPage("aptitude")).resolves.toMatchObject({ id: "u1", role });
  });

  it("shows everything with no setting or a malformed one", async () => {
    h.user = { id: "s1", role: "STUDENT" };
    for (const stored of [undefined, "aptitude", { hidden: "aptitude" }, { hidden: ["nonsense"] }]) {
      h.stored = stored;
      await expect(tabs.requireStudentSectionPage("aptitude")).resolves.toMatchObject({ id: "s1" });
    }
  });

  it("sends a signed-out visitor to sign in", async () => {
    await expect(tabs.requireStudentSectionPage("aptitude")).rejects.toBeInstanceOf(RedirectSentinel);
  });
});

describe("assertStudentSection and link helpers", () => {
  it("refuses a student in a hidden section with Forbidden, and nobody else", async () => {
    h.stored = { hidden: ["notes"] };
    await expect(tabs.assertStudentSection({ role: "STUDENT" }, "notes")).rejects.toMatchObject({
      status: 403,
      message: tabs.SECTION_HIDDEN_MESSAGE,
    });
    await expect(tabs.assertStudentSection({ role: "STUDENT" }, "bookmarks")).resolves.toBeUndefined();
    await expect(tabs.assertStudentSection({ role: "ADMIN" }, "notes")).resolves.toBeUndefined();
  });

  it("hiddenPrefixesFor and isHrefVisibleTo follow the role", async () => {
    h.stored = { hidden: ["leaderboard"] };
    expect(await tabs.hiddenPrefixesFor({ role: "STUDENT" })).toEqual(["/leaderboard"]);
    expect(await tabs.hiddenPrefixesFor({ role: "TA_MENTOR" })).toEqual([]);
    expect(await tabs.isHrefVisibleTo({ role: "STUDENT" }, "/leaderboard?period=week")).toBe(false);
    expect(await tabs.isHrefVisibleTo({ role: "STUDENT" }, "/problems/two-sum")).toBe(true);
    h.stored = { hidden: ["problems"] };
    expect(await tabs.isHrefVisibleTo({ role: "STUDENT" }, "/problems/two-sum")).toBe(false);
    expect(await tabs.isHrefVisibleTo({ role: "STUDENT" }, "/contests/weekly-1")).toBe(false);
    expect(await tabs.isHrefVisibleTo({ role: "STUDENT" }, "/assessments")).toBe(true);
  });
});

describe("student actions in a toggleable section check it", () => {
  /** `<file in src/server/actions>` → the section and the exports that must check it. */
  const GUARDED: Record<string, { key: StudentSectionKey | "plan"; exports: string[] }> = {
    "aptitude.ts": {
      key: "aptitude",
      exports: [
        "startMock",
        "serveMockQuestion",
        "saveMockAnswer",
        "advanceMockSection",
        "finaliseMockAttempt",
        "answerPractice",
        "recordPracticeQuestionServed",
      ],
    },
    "contests.ts": { key: "contests", exports: ["registerForContest", "startVirtualContest"] },
    "interviews.ts": { key: "interviews", exports: ["submitInterviewExperience", "withdrawInterviewExperience"] },
    "mock-interviews.ts": { key: "mock-interviews", exports: ["bookMockSlot", "giveUpMockSlot", "cancelMockInterview"] },
    "written.ts": { key: "written", exports: ["saveWrittenDraft", "submitWrittenAnswer"] },
    "account.ts": { key: "leave", exports: ["requestLeaveException", "cancelLeaveException"] },
    "notes.ts": { key: "notes", exports: ["createNote", "updateNote", "deleteNote", "previewNote"] },
    "bookmarks.ts": { key: "bookmarks", exports: ["toggleBookmark"] },
    "profile-export.ts": { key: "placement", exports: ["createProfileExport"] },
    // Practice: Submit, Run, hints, the editorial, the AI helper and the discussion (Problems hides Contests too).
    "judge.ts": { key: "problems", exports: ["submitSolution", "runCode"] },
    "help.ts": { key: "problems", exports: ["revealHint", "viewEditorial"] },
    "ai-helper.ts": { key: "problems", exports: ["askAiHelper"] },
    "discussion.ts": {
      key: "problems",
      exports: [
        "createDiscussionPost",
        "replyToDiscussionPost",
        "editDiscussionPost",
        "askDoubt",
        "replyToDoubt",
        "acceptDoubtAnswer",
        "reportContent",
      ],
    },
  };

  function body(source: string, name: string): string {
    const start = source.indexOf(`export async function ${name}(`);
    expect(start, name).toBeGreaterThanOrEqual(0);
    const next = source.indexOf("\nexport ", start + 1);
    return source.slice(start, next < 0 ? undefined : next);
  }

  it.each(Object.entries(GUARDED))("%s", (file, { key, exports }) => {
    const source = readFileSync(path.join(SRC, "server/actions", file), "utf8");
    for (const name of exports) {
      const text = body(source, name);
      const guard = text.indexOf("await requireActionUser()");
      const check = text.indexOf(`await assertStudentSection(user, "${key}")`);
      expect(check, `${file}#${name} checks "${key}"`).toBeGreaterThan(guard);
      expect(guard, `${file}#${name} guards first`).toBeGreaterThan(0);
    }
  });

  it("enrolling in a study plan checks the plan's own section (sheets or learn)", () => {
    const source = readFileSync(path.join(SRC, "server/actions/plans.ts"), "utf8");
    expect(source).toContain('kind === "SHEET" ? "sheets" : "learn"');
    // Leaving only deletes the student's own row and stays allowed.
    expect(source.match(/await assertStudentSection\(user, sectionOf\(plan\.kind\)\)/g)).toHaveLength(1);
  });

  it.each([
    ["app/api/aptitude/attempts/[attemptId]/clock/route.ts", "aptitude"],
    ["app/api/mock/[interviewId]/snapshot/route.ts", "mock-interviews"],
  ])("%s checks %s", (file, key) => {
    expect(readFileSync(path.join(SRC, file), "utf8")).toContain(`await assertStudentSection(user, "${key}")`);
  });
});

describe("setStudentTabs", () => {
  it("refuses anybody but a super-admin before touching anything", async () => {
    for (const role of ["STUDENT", "ADMIN", "TA_MENTOR", "PLACEMENT_OFFICER"]) {
      h.user = { id: "u1", role };
      const result = await setStudentTabs({ hidden: ["aptitude"], reason: REASON });
      expect(result.ok, role).toBe(false);
    }
    h.user = null;
    expect((await setStudentTabs({ hidden: ["aptitude"], reason: REASON })).ok).toBe(false);
    expect(h.upserts).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("requires a reason and only known sections", async () => {
    h.user = { id: "super_1", role: "SUPER_ADMIN" };
    expect((await setStudentTabs({ hidden: ["aptitude"], reason: "short" })).ok).toBe(false);
    expect((await setStudentTabs({ hidden: ["dashboard"], reason: REASON })).ok).toBe(false);
    expect((await setStudentTabs({ hidden: ["assessments"], reason: REASON })).ok).toBe(false);
    expect(h.upserts).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("saves in registry order and audits SENSITIVE with before and after", async () => {
    h.user = { id: "super_1", role: "SUPER_ADMIN" };
    h.stored = { hidden: ["notes"] };
    const result = await setStudentTabs({ hidden: ["leaderboard", "aptitude", "aptitude"], reason: REASON });
    expect(result).toEqual({ ok: true, data: { hidden: ["leaderboard", "aptitude"] } });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({
      where: { key: "studentTabs" },
      create: { key: "studentTabs", value: { hidden: ["leaderboard", "aptitude"] }, updatedById: "super_1" },
      update: { value: { hidden: ["leaderboard", "aptitude"] }, updatedById: "super_1" },
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "super_1",
        action: "settings.student_tabs_changed",
        entityType: "PlatformSetting",
        entityId: "studentTabs",
        sensitivity: "SENSITIVE",
        metadata: { from: { hidden: ["notes"] }, to: { hidden: ["leaderboard", "aptitude"] }, reason: REASON },
      }),
    );
    expect(h.revalidatePath).toHaveBeenCalledWith("/super/settings/tabs");
  });

  it("refuses a save that changes nothing", async () => {
    h.user = { id: "super_1", role: "SUPER_ADMIN" };
    h.stored = { hidden: ["aptitude"] };
    const result = await setStudentTabs({ hidden: ["aptitude"], reason: REASON });
    expect(result.ok).toBe(false);
    expect(h.upserts).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("refuses while impersonating", async () => {
    h.user = { id: "super_1", role: "SUPER_ADMIN", impersonation: { actorId: "super_1" } } as never;
    expect((await setStudentTabs({ hidden: [], reason: REASON })).ok).toBe(false);
    expect(h.upserts).toEqual([]);
  });
});
