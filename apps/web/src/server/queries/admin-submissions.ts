import "server-only";
import { unstable_noStore as noStore } from "next/cache";
import { z } from "zod";
import type { Prisma, SubmissionOrigin, SubmissionStatus } from "@recx/db";
import { LANGUAGE_KEYS, VERDICTS, isVerdict, submitEditorLanguage, type Verdict } from "@recx/shared";
import { filtersToWhere } from "@/lib/admin/student-filters";
import { audit } from "@/lib/audit";
import { scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { db } from "@/lib/db";
import { requestIpHash } from "@/lib/ip";

/**
 * Students' submissions, for staff (December 2026): the list, and one
 * submission with the code that was handed in.
 *
 * The college asked for this. Until December 2026 an ADMIN saw a
 * submission's verdict and never its code, except on the answer script of an
 * exam (admin-attempt-script.ts). A teacher who sets coding work has to be
 * able to read it, so they now may, under the same three conditions as the
 * script:
 *
 *   - only a student inside the reader's AdminScope; anybody else's
 *     submission is not found, exactly like a missing id;
 *   - every read of code writes one SENSITIVE AuditLog row naming the
 *     student, BEFORE the code is fetched, so a read that then failed is
 *     still on record;
 *   - one submission at a time, on its own page. The list never carries
 *     code, so browsing it reads nobody's work.
 *
 * Drafts and notes stay private to the student: this reads only what they
 * chose to submit. The exemption is named, with an exact count, in
 * tests/repo/admin-scope.test.ts (R5).
 */

export const SUBMISSION_PAGE_SIZE = 50;
/** At most this much of one program, so a pathological paste cannot hang a page. */
const SOURCE_RENDER_LIMIT = 200_000;
/** Other attempts at the same problem listed beside one submission. */
const ATTEMPTS_SHOWN = 50;

export const SUBMISSION_ORIGINS = ["PRACTICE", "CONTEST", "ASSESSMENT"] as const satisfies readonly SubmissionOrigin[];

const optional = <T extends z.ZodTypeAny>(schema: T) => schema.optional().catch(undefined);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00+05:30`)));

const filtersSchema = z.object({
  /** Roll number, email or name. */
  q: optional(z.string().trim().min(1).max(100)),
  /** A problem's code, its address, or words from its title. */
  problem: optional(z.string().trim().min(1).max(100)),
  verdict: optional(z.enum(VERDICTS)),
  language: optional(z.enum(LANGUAGE_KEYS)),
  origin: optional(z.enum(SUBMISSION_ORIGINS)),
  /** Campus days, inclusive. */
  from: optional(day),
  to: optional(day),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type SubmissionFilters = z.output<typeof filtersSchema>;

/** Filters from the URL: a value that does not parse is dropped, never an error. */
export function parseSubmissionFilters(params: Record<string, string | string[] | undefined>): SubmissionFilters {
  const pick = (key: string) => {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value === undefined || value.trim() === "" ? undefined : value;
  };
  return filtersSchema.parse(Object.fromEntries(Object.keys(filtersSchema.shape).map((key) => [key, pick(key)])));
}

export interface AdminSubmissionRow {
  readonly id: string;
  readonly createdAt: Date;
  readonly status: SubmissionStatus;
  readonly verdict: Verdict | null;
  readonly origin: SubmissionOrigin;
  readonly languageLabel: string;
  readonly passedCases: number;
  readonly totalCases: number;
  readonly sourceBytes: number;
  readonly problem: { readonly id: string; readonly displayCode: string; readonly title: string };
  readonly student: { readonly id: string; readonly collegeId: string; readonly name: string };
}

const ROW_SELECT = {
  id: true,
  createdAt: true,
  status: true,
  verdict: true,
  origin: true,
  passedCases: true,
  totalCases: true,
  sourceBytes: true,
  languageConfig: { select: { label: true } },
  problem: { select: { id: true, displayCode: true, title: true } },
  user: { select: { id: true, collegeId: true, firstName: true, lastName: true } },
} as const satisfies Prisma.SubmissionSelect;

function rowOf(s: Prisma.SubmissionGetPayload<{ select: typeof ROW_SELECT }>): AdminSubmissionRow {
  return {
    id: s.id,
    createdAt: s.createdAt,
    status: s.status,
    verdict: isVerdict(s.verdict) ? s.verdict : null,
    origin: s.origin,
    languageLabel: s.languageConfig.label,
    passedCases: s.passedCases,
    totalCases: s.totalCases,
    sourceBytes: s.sourceBytes,
    problem: s.problem,
    student: { id: s.user.id, collegeId: s.user.collegeId, name: `${s.user.firstName} ${s.user.lastName}`.trim() },
  };
}

function dateRange(f: SubmissionFilters): Prisma.DateTimeFilter | null {
  if (!f.from && !f.to) return null;
  return {
    ...(f.from ? { gte: new Date(`${f.from}T00:00:00+05:30`) } : {}),
    ...(f.to ? { lt: new Date(Date.parse(`${f.to}T00:00:00+05:30`) + 24 * 60 * 60 * 1000) } : {}),
  };
}

/** One page of in-scope submissions, newest first. Metadata only. */
export async function listStudentSubmissions(
  scope: StudentScope,
  f: SubmissionFilters,
): Promise<{ readonly rows: readonly AdminSubmissionRow[]; readonly hasNext: boolean }> {
  const created = dateRange(f);
  const rows = await db.submission.findMany({
    where: {
      user: scopedStudentWhere(scope, f.q ? filtersToWhere({ q: f.q }) : undefined),
      ...(f.verdict ? { verdict: f.verdict } : {}),
      ...(f.language ? { language: f.language } : {}),
      ...(f.origin ? { origin: f.origin } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(f.problem
        ? {
            problem: {
              OR: [
                { displayCode: { equals: f.problem, mode: "insensitive" } },
                { slug: f.problem.toLowerCase() },
                { title: { contains: f.problem, mode: "insensitive" } },
              ],
            },
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (f.page - 1) * SUBMISSION_PAGE_SIZE,
    take: SUBMISSION_PAGE_SIZE + 1,
    select: ROW_SELECT,
  });
  return { rows: rows.slice(0, SUBMISSION_PAGE_SIZE).map(rowOf), hasNext: rows.length > SUBMISSION_PAGE_SIZE };
}

export interface AdminSubmissionDetail extends AdminSubmissionRow {
  readonly revision: number;
  readonly maxTimeMs: number | null;
  readonly maxMemoryKb: number | null;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly compileOutput: string | null;
  readonly editorLanguage: string;
  /** Null once the code has been archived out of the database. */
  readonly source: string | null;
  /** Only the first part is shown: the program is longer than the page renders. */
  readonly cut: boolean;
  /** The student's attempts at the same problem, newest first, this one included. */
  readonly attempts: readonly AdminSubmissionRow[];
}

/** One in-scope submission with its code, or null. Audited before the code is read. */
export async function getStudentSubmission(
  actorId: string,
  scope: StudentScope,
  submissionId: string,
): Promise<AdminSubmissionDetail | null> {
  noStore();
  const row = await db.submission.findFirst({
    where: { id: submissionId, user: scopedStudentWhere(scope) },
    select: {
      ...ROW_SELECT,
      language: true,
      maxTimeMs: true,
      maxMemoryKb: true,
      score: true,
      maxScore: true,
      compileOutput: true,
      problemVersion: { select: { revision: true } },
    },
  });
  if (!row) return null;

  // Before the code, deliberately. See the module comment.
  await audit({
    actorId,
    action: "submission.source.read",
    entityType: "Submission",
    entityId: row.id,
    targetUserId: row.user.id,
    sensitivity: "SENSITIVE",
    metadata: { problem: row.problem.displayCode, origin: row.origin },
    ipHash: await requestIpHash(),
  });

  const [stored, attempts] = await Promise.all([
    db.submissionSource.findUnique({ where: { submissionId: row.id }, select: { source: true, archivedAt: true } }),
    db.submission.findMany({
      where: { problemId: row.problem.id, user: scopedStudentWhere(scope, { id: row.user.id }) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: ATTEMPTS_SHOWN,
      select: ROW_SELECT,
    }),
  ]);
  const source = stored && stored.archivedAt === null ? stored.source : null;
  return {
    ...rowOf(row),
    revision: row.problemVersion.revision,
    maxTimeMs: row.maxTimeMs,
    maxMemoryKb: row.maxMemoryKb,
    score: row.score,
    maxScore: row.maxScore,
    compileOutput: row.compileOutput,
    editorLanguage: submitEditorLanguage(row.language),
    source: source === null ? null : source.slice(0, SOURCE_RENDER_LIMIT),
    cut: source !== null && source.length > SOURCE_RENDER_LIMIT,
    attempts: attempts.map(rowOf),
  };
}
