/**
 * Which student sections (tabs) a super-admin may switch off
 * (PlatformSetting "studentTabs", value `{ hidden: string[] }`).
 *
 * Pure: no I/O. The web app reads the setting per request and hides a
 * section from STUDENT users only — its nav entries and links disappear, its
 * pages answer 404 and its student actions refuse. Staff are unaffected.
 *
 * Deliberately NOT toggleable: Dashboard, Problems, Assessments (a proctored
 * paper must always be reachable), Profile, Notifications and the help pages.
 * A missing or malformed setting means every section is visible; unknown keys
 * in the stored value are ignored.
 */

export const STUDENT_TABS_SETTING_KEY = "studentTabs";

export interface StudentSection {
  readonly key: string;
  readonly label: string;
  /** One line for the settings page. */
  readonly description: string;
  /** Route prefixes this section covers ("/aptitude" covers "/aptitude/..."). */
  readonly routes: readonly string[];
}

const section = (key: string, label: string, description: string, routes: string[]): StudentSection =>
  Object.freeze({ key, label, description, routes: Object.freeze(routes) });

export const STUDENT_SECTIONS = Object.freeze([
  section("sheets", "Sheets", "Curated problem sheets", ["/sheets"]),
  section("learn", "Learn", "Guided learning tracks", ["/learn"]),
  section("revision", "Revision", "Spaced revision of solved problems", ["/revision"]),
  section("contests", "Contests", "Timed contests, standings and ratings", ["/contests"]),
  section("leaderboard", "Leaderboard", "XP rankings", ["/leaderboard"]),
  section("aptitude", "Aptitude", "Aptitude practice and mocks", ["/aptitude"]),
  section("mock-interviews", "Mock interviews", "Booking mock interviews with a TA", ["/mock-interviews"]),
  section("interviews", "Interviews", "Interview experiences shared by students", ["/interviews"]),
  section("written", "Written", "Written and design questions", ["/written"]),
  section("placement", "Readiness", "The placement readiness score", ["/placement"]),
  section("bookmarks", "Bookmarks", "Saved problems", ["/bookmarks"]),
  section("notes", "Notes", "Private notes", ["/notes"]),
  section("leave", "Excused days", "Reporting days a student was ill or away", ["/account/leave"]),
] as const);

export type StudentSectionKey =
  | "sheets"
  | "learn"
  | "revision"
  | "contests"
  | "leaderboard"
  | "aptitude"
  | "mock-interviews"
  | "interviews"
  | "written"
  | "placement"
  | "bookmarks"
  | "notes"
  | "leave";

export const STUDENT_SECTION_KEYS: readonly StudentSectionKey[] = Object.freeze(
  STUDENT_SECTIONS.map((s) => s.key as StudentSectionKey),
);

export function isStudentSectionKey(value: unknown): value is StudentSectionKey {
  return typeof value === "string" && (STUDENT_SECTION_KEYS as readonly string[]).includes(value);
}

export function studentSection(key: StudentSectionKey): StudentSection {
  return STUDENT_SECTIONS.find((s) => s.key === key)!;
}

export interface StudentTabsSetting {
  /** Hidden section keys, in registry order, without duplicates. */
  readonly hidden: readonly StudentSectionKey[];
}

/**
 * The effective setting for a stored value. Anything that is not an object
 * with a `hidden` array means nothing is hidden; entries that are not known
 * section keys are dropped.
 */
export function parseStudentTabsSetting(value: unknown): StudentTabsSetting {
  const record = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const raw = Array.isArray(record.hidden) ? record.hidden : [];
  const wanted = new Set(raw.filter(isStudentSectionKey));
  return Object.freeze({ hidden: Object.freeze(STUDENT_SECTION_KEYS.filter((key) => wanted.has(key))) });
}

/** Strip any query or hash and a trailing slash. */
function pathOf(href: string): string {
  const cut = href.search(/[?#]/);
  const path = cut >= 0 ? href.slice(0, cut) : href;
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/** Is `href` the route `prefix` or below it? ("/notes/new" is under "/notes"; "/notesx" is not.) */
export function hrefUnder(href: string, prefix: string): boolean {
  const path = pathOf(href);
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** The section an href belongs to, or null for an always-visible route. */
export function sectionForHref(href: string): StudentSectionKey | null {
  for (const s of STUDENT_SECTIONS) if (s.routes.some((route) => hrefUnder(href, route))) return s.key as StudentSectionKey;
  return null;
}

/** The route prefixes of the hidden sections. */
export function hiddenRoutePrefixes(hidden: readonly StudentSectionKey[]): string[] {
  return STUDENT_SECTIONS.filter((s) => hidden.includes(s.key as StudentSectionKey)).flatMap((s) => [...s.routes]);
}
