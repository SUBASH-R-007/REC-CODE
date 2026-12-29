"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@recx/db";
import {
  CONSENT_SETTING_KEY,
  parseSebKey,
  parseSignInMethod,
  RETENTION_SETTING_KEY,
  retentionSettingSchema,
  sebSettingKey,
  SIGN_IN_METHOD_SETTING_KEY,
  SIGN_IN_METHODS,
  type SignInMethod,
} from "@recx/shared";
import { audit } from "@/lib/audit";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { ValidationError, runAction, type ActionResult } from "@/lib/errors";
import {
  EXAM_BROWSER_SETTING_KEY,
  examBrowserSettingSchema,
  type ExamBrowserSetting,
} from "@/lib/exam/exam-browser-setting";
import { requestIpHash } from "@/lib/ip";

/**
 * Retention policy, SUPER_ADMIN only (capability "settings.write"). The
 * retention durations are fixed in code and shown read-only; the one
 * editable control is the legal hold, which suspends every purge (the
 * scheduler's retention job and the SUBMISSION_PURGE executor both read it).
 * Other keys of the stored value are kept as they are.
 */

const legalHoldSchema = z.object({
  enabled: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(10, "Give a reason of at least 10 characters. It is recorded in the audit log.")
    .max(500, "Keep the reason under 500 characters."),
});
export type SetLegalHoldInput = z.input<typeof legalHoldSchema>;

export async function setLegalHold(input: SetLegalHoldInput): Promise<ActionResult<{ legalHold: boolean }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = legalHoldSchema.parse(input);
    const changedAt = new Date().toISOString();
    const previous = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"setting:" + RETENTION_SETTING_KEY}))`;
      const row = await tx.platformSetting.findUnique({ where: { key: RETENTION_SETTING_KEY } });
      // An unreadable stored value is replaced, never merged into.
      const current = row ? retentionSettingSchema.safeParse(row.value) : null;
      const base = current?.success ? current.data : {};
      if ((base.legalHold === true) === parsed.enabled) {
        throw new ValidationError(parsed.enabled ? "A legal hold is already in force." : "No legal hold is in force.");
      }
      const value = retentionSettingSchema.parse({
        ...base,
        legalHold: parsed.enabled,
        legalHoldReason: parsed.reason,
        legalHoldChangedAt: changedAt,
        legalHoldChangedById: actor.id,
      }) as Prisma.InputJsonObject;
      await tx.platformSetting.upsert({
        where: { key: RETENTION_SETTING_KEY },
        create: { key: RETENTION_SETTING_KEY, value, updatedById: actor.id },
        update: { value, updatedById: actor.id },
      });
      return { legalHold: base.legalHold === true, valid: current ? current.success : true };
    });
    await audit({
      actorId: actor.id,
      action: "settings.retention.legal_hold",
      entityType: "PlatformSetting",
      entityId: RETENTION_SETTING_KEY,
      sensitivity: "SECURITY",
      metadata: {
        from: previous.legalHold,
        to: parsed.enabled,
        previousValueReadable: previous.valid,
        reason: parsed.reason,
        changedAt,
      },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/policy");
    revalidatePath("/super");
    return { legalHold: parsed.enabled };
  }, "setLegalHold");
}

const collegeSebSchema = z
  .object({
    configKey: z.string().max(200),
    browserExamKey: z.string().max(200),
  })
  .strict();
export type SetCollegeSebKeysInput = z.input<typeof collegeSebSchema>;

/**
 * The college-wide Safe Exam Browser pair (Phase 13d).
 *
 * A kiosk paper verifies `sha256(url + key)` on every request against the
 * keys for the hall a candidate is sitting in; `sebKeysFor` falls back to
 * this pair when a hall has none of its own. Phase 12z gave the halls a
 * screen and recorded that this one had none: the setting was read and
 * nothing in the product ever wrote it, so a department that wanted one
 * default for every hall needed a hand-written SQL statement.
 *
 * **Here and not on the assessment page**, which is the fence doing its
 * job. `PlatformSetting` is the super-admin's table -- capability
 * `settings.write`, five allowlisted action files -- and
 * `tests/repo/platform-setting-writes.test.ts` refused the first draft of
 * the hall keys for writing it from a STAFF action. A hall's key belongs
 * to whoever runs the hall; a college-wide default belongs to whoever
 * runs the college.
 *
 * Audited at SECURITY, recording WHETHER each key was set and never
 * which: an audit row carrying the key would be a second copy of it in a
 * table more people can read.
 */
/**
 * The named contact SPEC §6 asks to be on screen beside the consent points
 * (Phase 16e). A setting rather than a constant because it is a person at a
 * college, and a person who leaves must be replaceable without a deploy.
 *
 * The name and the address ARE the audited values here, unlike the SEB keys
 * above where only "whether" is recorded: this is a published contact, not
 * a secret, and the question a reader will have later is who it was.
 */
export async function setConsentContact(input: unknown): Promise<ActionResult<{ name: string }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { parseConsentContact } = await import("@/lib/exam/consent");
    const saved = parseConsentContact(input);
    await db.platformSetting.upsert({
      where: { key: CONSENT_SETTING_KEY },
      create: { key: CONSENT_SETTING_KEY, value: saved, updatedById: actor.id },
      update: { value: saved, updatedById: actor.id },
    });
    await audit({
      actorId: actor.id,
      action: "settings.consent_contact_changed",
      entityType: "PlatformSetting",
      entityId: CONSENT_SETTING_KEY,
      sensitivity: "NORMAL",
      metadata: { name: saved.name, email: saved.email },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/policy");
    return { name: saved.name };
  }, "setConsentContact");
}

/**
 * Phase 16j. Whether ADMIN and SUPER_ADMIN accounts must have a second
 * factor (`docs/ROADMAP.md` §3.1, `docs/RUNBOOK.md` §2.22).
 *
 * SECURITY, and refused outright with no encryption key configured: turning
 * it on without one would send every admin to an enrolment page that cannot
 * mint a secret, and the super-admin doing it would be caught by their own
 * switch. Switching it OFF never weakens an account that has already
 * enrolled -- a confirmed credential is always asked for at sign-in,
 * whatever this setting says (`secondFactorDemanded`).
 */
export async function setSecondFactorPolicy(input: unknown): Promise<ActionResult<{ required: boolean }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { SECOND_FACTOR_SETTING_KEY } = await import("@recx/shared");
    const { secondFactorConfigured } = await import("@/lib/auth/totp");
    const required = z.object({ required: z.boolean() }).parse(input).required;
    if (required && !secondFactorConfigured()) {
      throw new ValidationError(
        "This deployment has no TOTP_ENCRYPTION_KEY, so an admin could not set up an authenticator app. See docs/RUNBOOK.md §2.22.",
      );
    }
    const value = required ? "true" : "false";
    await db.platformSetting.upsert({
      where: { key: SECOND_FACTOR_SETTING_KEY },
      create: { key: SECOND_FACTOR_SETTING_KEY, value, updatedById: actor.id },
      update: { value, updatedById: actor.id },
    });
    await audit({
      actorId: actor.id,
      action: "settings.second_factor_policy_changed",
      entityType: "PlatformSetting",
      entityId: SECOND_FACTOR_SETTING_KEY,
      sensitivity: "SECURITY",
      metadata: { required },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/policy");
    return { required };
  }, "setSecondFactorPolicy");
}

/**
 * The wrong-password lock (trial-run request): on by default; the
 * super-admin may turn it off, for an exam where a hall of students locking
 * themselves out costs more than the guessing it stops.
 *
 * SECURITY-audited in both directions. Off still keeps the per-address
 * flood guard (`login-lockout.ts` says why), and never touches the second
 * factor: an account with an authenticator app is asked for a code either
 * way.
 */
export async function setLoginLockout(input: unknown): Promise<ActionResult<{ enabled: boolean }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { LOGIN_LOCKOUT_SETTING_KEY, forgetLoginLockoutSetting } = await import("@/lib/auth/login-lockout");
    const enabled = z.object({ enabled: z.boolean() }).parse(input).enabled;
    const value = enabled ? "true" : "false";
    await db.platformSetting.upsert({
      where: { key: LOGIN_LOCKOUT_SETTING_KEY },
      create: { key: LOGIN_LOCKOUT_SETTING_KEY, value, updatedById: actor.id },
      update: { value, updatedById: actor.id },
    });
    forgetLoginLockoutSetting();
    await audit({
      actorId: actor.id,
      action: "settings.login_lockout_changed",
      entityType: "PlatformSetting",
      entityId: LOGIN_LOCKOUT_SETTING_KEY,
      sensitivity: "SECURITY",
      metadata: { enabled },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/policy");
    return { enabled };
  }, "setLoginLockout");
}

/**
 * How people sign in: a password, Google, or both (December 2026).
 *
 * SECURITY-audited, with what it was before. Four refusals, all so that
 * this switch cannot lock anybody out:
 *
 *   * Google cannot be chosen until it is set up on the server;
 *   * "Google only" cannot be chosen until somebody has signed in with
 *     Google here in the last month. Settings that look right can still be
 *     wrong at Google's end, and a real sign-in is the only proof;
 *   * nor by a super-admin with no password, which would be no way back in;
 *   * nor while a paper or a problem needs Safe Exam Browser, which cannot
 *     open Google's page.
 *
 * Super-admins keep their passwords whatever is chosen, and nobody who is
 * signed in is signed out, except a session still on a department's password.
 */
export async function setSignInMethod(input: unknown): Promise<ActionResult<{ method: SignInMethod }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { googleSetupState } = await import("@/lib/auth/google");
    const { googleSignInProven } = await import("@/server/queries/super-sign-in-method");
    const { method } = z.object({ method: z.enum(SIGN_IN_METHODS) }).strict().parse(input);
    if (method !== "PASSWORD" && googleSetupState() !== "ready") {
      throw new ValidationError("Google is not set up on this server yet. See docs/RUNBOOK.md §2.40.");
    }
    if (method === "GOOGLE" && actor.passwordHash === null) {
      throw new ValidationError(
        "Your own account has no password, so you could not get back in if Google stopped working. Ask a super-admin who has one to make this change.",
      );
    }
    if (method === "GOOGLE" && !(await googleSignInProven())) {
      throw new ValidationError(
        "Nobody has signed in with Google here yet. Choose “Password or Google” first, sign in once with Google, then come back.",
      );
    }
    if (method === "GOOGLE") {
      const { safeExamBrowserInUse } = await import("@/lib/auth/sign-in-method");
      const { papers, problems } = await safeExamBrowserInUse();
      if (papers + problems > 0) {
        throw new ValidationError(
          `Google does not open in Safe Exam Browser, and it is in use (upcoming or open papers: ${papers}, problems: ${problems}). Move them to REC Exam Browser first.`,
        );
      }
    }
    const previous = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"setting:" + SIGN_IN_METHOD_SETTING_KEY}))`;
      const row = await tx.platformSetting.findUnique({
        where: { key: SIGN_IN_METHOD_SETTING_KEY },
        select: { value: true },
      });
      await tx.platformSetting.upsert({
        where: { key: SIGN_IN_METHOD_SETTING_KEY },
        create: { key: SIGN_IN_METHOD_SETTING_KEY, value: method, updatedById: actor.id },
        update: { value: method, updatedById: actor.id },
      });
      // A sign-in waiting for its authenticator code came through a door that
      // may just have closed. It starts again.
      await tx.secondFactorChallenge.deleteMany({ where: { user: { role: { not: "SUPER_ADMIN" } } } });
      return parseSignInMethod(row?.value);
    });
    await audit({
      actorId: actor.id,
      action: "settings.sign_in_method_changed",
      entityType: "PlatformSetting",
      entityId: SIGN_IN_METHOD_SETTING_KEY,
      sensitivity: "SECURITY",
      metadata: { from: previous, to: method },
      ipHash: await requestIpHash(),
    });
    revalidatePath("/super/settings/policy");
    return { method };
  }, "setSignInMethod");
}

export async function setCollegeSebKeys(
  input: SetCollegeSebKeysInput,
): Promise<ActionResult<{ configKey: boolean; browserExamKey: boolean }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const parsed = collegeSebSchema.parse(input);

    const config = parseSebKey(parsed.configKey);
    const browser = parseSebKey(parsed.browserExamKey);
    if (!config.ok || !browser.ok) {
      throw new ValidationError(
        "A key is the hex digest Safe Exam Browser shows in its Config Tool — 64 characters of 0-9 and a-f. Copy it exactly, or leave the box empty to clear it.",
      );
    }

    const key = sebSettingKey(null);
    const value = {
      ...(config.key === null ? {} : { configKey: config.key }),
      ...(browser.key === null ? {} : { browserExamKey: browser.key }),
    } as Prisma.InputJsonObject;
    await db.platformSetting.upsert({
      where: { key },
      create: { key, value, updatedById: actor.id },
      update: { value, updatedById: actor.id },
    });

    await audit({
      actorId: actor.id,
      action: "settings.seb_keys_changed",
      entityType: "PlatformSetting",
      entityId: key,
      sensitivity: "SECURITY",
      metadata: {
        scope: "college",
        // Whether, never which.
        configKeySet: config.key !== null,
        browserExamKeySet: browser.key !== null,
      },
      ipHash: await requestIpHash(),
    });

    revalidatePath("/super/settings/integrations");
    return { configKey: config.key !== null, browserExamKey: browser.key !== null };
  }, "setCollegeSebKeys");
}


/**
 * The lowest REC Exam Browser version this deployment accepts (Phase 14f).
 *
 * The same situation the Safe Exam Browser pair was in before 13d: the
 * value lived in a `PlatformSetting` row with no screen, so the only way
 * to cut off a bad build was a hand-written SQL statement against a
 * production database, at nine in the morning, with a hall waiting. That
 * is not a control anybody would use.
 *
 * Raising it is the emergency lever: a build with a flaw stops being
 * usable the day it is known, because `checkContainment` refuses an
 * attestation presenting a lower version. It is therefore also a lever
 * that locks candidates out of their exam if it is set above what they
 * have installed -- which is why the audit row records both the previous
 * value and the new one, and why clearing it is one obvious action rather
 * than a field somebody has to blank.
 */
/**
 * Read, change and write the exam-browser setting under one lock
 * (Phase 14i).
 *
 * It became necessary the moment the setting had two fields. The floor's
 * action used to replace the whole stored value with `{ minVersion }`,
 * which was correct while that was the only field and would have silently
 * cleared the download switch the first time somebody edited the floor.
 * Two controls on one JSON row have to merge, and they have to merge
 * inside the advisory lock, or two super-admins on the same screen lose
 * one of the two changes.
 *
 * An unreadable stored value is REPLACED rather than merged into, the same
 * way the retention setting above does it: merging into something that
 * does not parse means carrying its mistake forward for ever.
 */
async function changeExamBrowserSetting(
  change: (current: ExamBrowserSetting) => ExamBrowserSetting,
): Promise<{ previous: ExamBrowserSetting; next: ExamBrowserSetting }> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"setting:" + EXAM_BROWSER_SETTING_KEY}))`;
    const row = await tx.platformSetting.findUnique({ where: { key: EXAM_BROWSER_SETTING_KEY } });
    const parsed = row ? examBrowserSettingSchema.safeParse(row.value) : null;
    const previous: ExamBrowserSetting = parsed?.success ? parsed.data : {};
    const next = change(previous);
    const value = next as Prisma.InputJsonValue;
    await tx.platformSetting.upsert({
      where: { key: EXAM_BROWSER_SETTING_KEY },
      create: { key: EXAM_BROWSER_SETTING_KEY, value },
      update: { value },
    });
    return { previous, next };
  });
}

const versionFloorSchema = z.object({
  /** Empty clears the floor, which is how a hall gets unstuck in a hurry. */
  minVersion: z.string().trim().max(32, "That is not a version."),
});
export type SetExamBrowserFloorInput = z.input<typeof versionFloorSchema>;

export async function setExamBrowserVersionFloor(
  input: SetExamBrowserFloorInput,
): Promise<ActionResult<{ minVersion: string | null }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { minVersion } = versionFloorSchema.parse(input);
    // Validated before the lock is taken: a bad version should be a message
    // on the screen, not a transaction that opens and rolls back.
    const checked = minVersion === "" ? undefined : examBrowserSettingSchema.parse({ minVersion }).minVersion;

    const { previous, next } = await changeExamBrowserSetting((current) => {
      const merged = { ...current };
      if (checked === undefined) delete merged.minVersion;
      else merged.minVersion = checked;
      return merged;
    });

    await audit({
      actorId: actor.id,
      action: "settings.exam_browser_floor_set",
      entityType: "PlatformSetting",
      entityId: EXAM_BROWSER_SETTING_KEY,
      sensitivity: "SECURITY",
      /**
       * Both values, because this is a lever that can lock a hall out of
       * an exam, and "what was it before" is the first question anybody
       * asks when it does. Neither is a secret: a version number is
       * printed on the public page at /exam-browser.
       */
      metadata: {
        previous: previous.minVersion ?? null,
        minVersion: next.minVersion ?? null,
        ipHash: await requestIpHash(),
      },
    });

    revalidatePath("/super/settings/integrations");
    revalidatePath("/exam-browser");
    return { minVersion: next.minVersion ?? null };
  }, "setExamBrowserVersionFloor");
}

const downloadsSchema = z.object({ enabled: z.boolean() });
export type SetExamBrowserDownloadsInput = z.input<typeof downloadsSchema>;

/**
 * Whether `/exam-browser` hands out the installer (Phase 14i).
 *
 * A switch over the DOWNLOAD and not over the button: the route reads this
 * on every request, so turning it off takes the file away from anybody who
 * kept the link, which is the only version of this control worth having.
 *
 * Audited at SECURITY, like the floor beside it, for a different reason.
 * The floor can stop a hall sitting; this one decides whether a college is
 * publishing an executable from its own hostname, and "who turned that on"
 * is a question somebody will eventually ask.
 */
export async function setExamBrowserDownloads(
  input: SetExamBrowserDownloadsInput,
): Promise<ActionResult<{ enabled: boolean }>> {
  return runAction(async () => {
    const actor = await requireSuperAdmin();
    const { enabled } = downloadsSchema.parse(input);

    const { previous, next } = await changeExamBrowserSetting((current) => ({
      ...current,
      downloadsEnabled: enabled,
    }));

    await audit({
      actorId: actor.id,
      action: "settings.exam_browser_downloads_set",
      entityType: "PlatformSetting",
      entityId: EXAM_BROWSER_SETTING_KEY,
      sensitivity: "SECURITY",
      metadata: {
        previous: previous.downloadsEnabled ?? false,
        enabled: next.downloadsEnabled ?? false,
        ipHash: await requestIpHash(),
      },
    });

    revalidatePath("/super/settings/integrations");
    revalidatePath("/exam-browser");
    return { enabled: next.downloadsEnabled ?? false };
  }, "setExamBrowserDownloads");
}
