import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import type { Role, User } from "@recx/db";
import {
  STUDENT_TABS_SETTING_KEY,
  effectiveHiddenSections,
  hiddenRoutePrefixes,
  parseStudentTabsSetting,
  sectionForHref,
  type StudentSectionKey,
  type StudentTabsSetting,
  // The subpath, not the barrel: `optimizePackageImports` maps the barrel's
  // exports once per `next dev` process, so a running dev server resolved
  // these (added later) to undefined and every student page answered 500.
} from "@recx/shared/student-tabs";
import { requireUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { ForbiddenError } from "@/lib/errors";

/**
 * Student sections a super-admin has switched off (PlatformSetting
 * "studentTabs"; registry in packages/shared/src/student-tabs.ts).
 *
 * Read per request (cache()d for the request only), so a change applies on
 * the next request. A hidden section is hidden from STUDENT users only —
 * staff, mentors and placement officers see every section as before.
 */

export const SECTION_HIDDEN_MESSAGE = "This section is turned off by your college.";

export const getStudentTabsSetting = cache(async (): Promise<StudentTabsSetting> => {
  const row = await db.platformSetting.findUnique({ where: { key: STUDENT_TABS_SETTING_KEY }, select: { value: true } });
  return parseStudentTabsSetting(row?.value);
});

/**
 * The sections hidden from this viewer: none unless they are a student. The
 * chosen sections plus every section that requires one of them (hiding
 * Problems hides Contests, Sheets, Learn, Revision and Bookmarks too).
 */
export async function hiddenSectionsFor(user: { role: Role }): Promise<readonly StudentSectionKey[]> {
  if (user.role !== "STUDENT") return [];
  return effectiveHiddenSections((await getStudentTabsSetting()).hidden);
}

/** The route prefixes hidden from this viewer (for the shell and link filtering). */
export async function hiddenPrefixesFor(user: { role: Role }): Promise<string[]> {
  return hiddenRoutePrefixes(await hiddenSectionsFor(user));
}

/** May this viewer follow `href`? Always true for routes outside every toggleable section. */
export async function isHrefVisibleTo(user: { role: Role }, href: string): Promise<boolean> {
  const key = sectionForHref(href);
  return key === null || !(await hiddenSectionsFor(user)).includes(key);
}

/**
 * Section page guard: a hidden section answers 404 to a student. Returns the
 * signed-in user, so a page calls it in place of requireUser.
 *
 * Every page.tsx under a toggleable section calls it as its own guard, not
 * only the section layout: an RSC navigation whose router state already holds
 * the layout segment re-renders just the page, so a layout guard alone never
 * runs for it (test/student-tabs.test.ts enforces both). The layout keeps it
 * as defence in depth. Calls requireUser itself, because a nested layout
 * renders alongside the (student) layout rather than after it.
 */
export async function requireStudentSectionPage(key: StudentSectionKey): Promise<User> {
  const user = await requireUser();
  if ((await hiddenSectionsFor(user)).includes(key)) notFound();
  return user;
}

/**
 * Student action / route guard, called right after the action's own guard:
 * a hidden section refuses a student with Forbidden.
 */
export async function assertStudentSection(user: { role: Role }, key: StudentSectionKey): Promise<void> {
  if ((await hiddenSectionsFor(user)).includes(key)) throw new ForbiddenError(SECTION_HIDDEN_MESSAGE);
}
