import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, ButtonLink, Card, CardHeader, EmptyState } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { formatCampusDateTime } from "@/lib/help/copy";
import { getAssessmentDetail } from "@/server/queries/admin-assessments";
import { listNamedCohortOptions } from "@/server/queries/admin-cohorts";
import { describeAudience, resolveAudience } from "@/lib/exam/audience";
import { AudienceForm } from "@/components/admin/assessments/audience-form";
import {
  AddMcqForm,
  AddQuestionForm,
  RemoveAlternativeButton,
  RemoveMcqButton,
  RemoveQuestionButton,
  ScheduleHallForm,
  StatusButtons,
} from "@/components/admin/assessments/assessment-forms";
import { DuplicateAssessmentForm } from "@/components/admin/assessments/duplicate-form";
import { SebKeysForm } from "@/components/admin/assessments/seb-keys-form";
import { hallsWithoutBrowserExamKey } from "@/lib/exam/seb-posture";
import { AssessmentLanguagesForm } from "@/components/admin/assessments/languages-form";
import { QuestionLanguagesForm } from "@/components/admin/assessments/question-languages-form";
import {
  EditMcqForm,
  EditTermsForm,
  MakeRandomSetForm,
  ProctorCodePanel,
  QuestionPointsForm,
  SplitRandomSetButton,
} from "@/components/admin/assessments/paper-edit-forms";
import { istLocalInput } from "@/components/admin/admin-ui";

export const metadata: Metadata = { title: "Assessment" };

const TD = "px-3 py-2";

const MODE_LABEL: Record<string, string> = {
  ADVISORY: "Advisory — watched and recorded, sat anywhere",
  REMOTE_MONITORED: "Remote monitored — a registered device",
  KIOSK_SEB: "Kiosk (Safe Exam Browser), verified per request",
  KIOSK_RECX: "Kiosk (REC Exam Browser), verified per request against a key minted for each sitting",
  LAB_SUPERVISED: "Lab supervised — a college hall, on the hall's network",
};

/**
 * One assessment: its terms, its questions, its halls, and the one button
 * that moves it along (Phase 12a).
 *
 * What stays editable (trial-run fixes): the terms until the paper is
 * closed (proctor mode and placement fixed while it is open); the
 * questions until it is opened for candidates and nobody has sat it; the
 * proctor code until it is archived. Every action re-checks this itself,
 * and the database keeps the closed paper's terms besides.
 */
export default async function AdminAssessmentPage({ params }: { params: Promise<{ id: string }> }) {
  /**
   * The scoped guard (Phase 13j). This page reads no candidate itself,
   * but it shares a query module with the list, which counts sittings by
   * the reader's own students -- and `tests/repo/admin-scope.test.ts` R8
   * asks every page that can reach a student read to load its scope
   * rather than rely on which export it happens to call.
   */
  await requireAdminScopePage();
  const { id } = await params;
  const [assessment, cohortOptions] = await Promise.all([getAssessmentDetail(id), listNamedCohortOptions()]);
  if (!assessment) notFound();
  /** Who sits it, both ways a paper can say so (lib/exam/audience.ts). */
  const audience = resolveAudience({
    legacy: {
      batchYear: assessment.audienceBatchYear,
      departmentCode: assessment.audienceDepartmentCode,
      section: assessment.audienceSection,
    },
    rows: assessment.audienceTargets,
  });
  const cohortNames = new Map(
    [
      ...cohortOptions.map((c) => [c.id, c.name] as const),
      ...assessment.audienceTargets.flatMap((t) =>
        t.cohortId !== null && t.cohortName !== null ? [[t.cohortId, t.cohortName] as const] : [],
      ),
    ],
  );
  const audienceLines = describeAudience(audience, cohortNames);
  // A Config Key alone proves the right .seb file, not SEB: a hall with no
  // Browser Exam Key lets an ordinary browser forge the header.
  const hallsOpenToForgery =
    assessment.proctorMode === "KIOSK_SEB" ? hallsWithoutBrowserExamKey(assessment.sessions, assessment.sebCollegeKeys) : [];

  /** Questions are fixed once anybody can sit the paper. */
  const questionsEditable =
    (assessment.status === "DRAFT" || assessment.status === "PUBLISHED") && assessment.attempts === 0;
  const termsEditable = assessment.status !== "CLOSED" && assessment.status !== "ARCHIVED";
  /** Random sets: how many problems each set holds, for the badge. */
  const setSize = new Map<string, { questions: number; problems: number; first: string }>();
  for (const p of assessment.problems) {
    if (p.bankGroup === null) continue;
    const now = setSize.get(p.bankGroup) ?? { questions: 0, problems: 0, first: p.id };
    setSize.set(p.bankGroup, {
      questions: now.questions + 1,
      problems: now.problems + 1 + p.alternatives.length,
      first: now.first,
    });
  }
  /**
   * What the paper accepts, which is the most a question can be narrowed
   * to: the ticked list, or every installed language when nothing is
   * ticked (Phase 13c).
   */
  const paperLanguages =
    assessment.allowedLanguages.length === 0
      ? assessment.availableLanguages
      : assessment.availableLanguages.filter((language) => assessment.allowedLanguages.includes(language.key));
  const needsAllowlist = assessment.proctorMode === "LAB_SUPERVISED";
  /**
   * The next free number in the palette, which is ONE list across both
   * kinds (Phase 12r): suggesting a number a coding question already holds
   * would mean the author's first attempt is always refused.
   */
  const nextPosition =
    Math.max(0, ...assessment.problems.map((p) => p.position), ...assessment.mcqs.map((m) => m.position)) + 1;

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-text">{assessment.title}</h1>
          <p className="mt-1 text-sm text-text-secondary">
            {assessment.slug} · {MODE_LABEL[assessment.proctorMode] ?? assessment.proctorMode}
          </p>
          {/**
            * The two per-paper watching options (Phase 12s), named only
            * when they are on: a list of everything that is off is a list
            * nobody reads. docs/PROCTORING.md §9 says what each does and
            * what it does not.
            */}
          {assessment.refuseOutsidePaste || assessment.sitInPopup ? (
            <p className="mt-1 flex flex-wrap gap-2 text-xs">
              {assessment.refuseOutsidePaste ? (
                <span className="rounded-md border border-primary/30 bg-primary-subtle px-1.5 py-0.5 text-text">
                  Only text copied inside pastes
                </span>
              ) : null}
              {assessment.sitInPopup ? (
                <span className="rounded-md border border-primary/30 bg-primary-subtle px-1.5 py-0.5 text-text">
                  Opens in its own window
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={assessment.status === "OPEN" ? "success" : assessment.status === "DRAFT" ? "warning" : "info"}>
            {assessment.status}
          </Badge>
          {/**
            * The way to the marks (Phase 12y). Shown once anybody has sat
            * the paper, because a Results link on a paper nobody has
            * opened leads to an empty table and reads like something is
            * broken.
            */}
          {assessment.attempts > 0 ? (
            <ButtonLink href={`/admin/assessments/${assessment.id}/results`}>
              Results ({assessment.attempts})
            </ButtonLink>
          ) : null}
          <ButtonLink href="/admin/assessments" variant="outline">
            Back
          </ButtonLink>
        </div>
      </div>

      <Card className="mb-6 p-5">
        <CardHeader title="Terms" />
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Window</dt>
            <dd>
              {formatCampusDateTime(assessment.opensAt)} → {formatCampusDateTime(assessment.closesAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Clock</dt>
            <dd>{Math.round(assessment.durationSec / 60)} minutes</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Attempts</dt>
            <dd>{assessment.maxAttempts}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Focus warnings</dt>
            <dd>
              {assessment.maxFocusWarnings}, then{" "}
              {assessment.onLimit === "AUTOSUBMIT" ? "submit what they have" : "flag it for a reviewer"}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Placement</dt>
            <dd>{assessment.affectsPlacementEligibility ? "May count towards eligibility" : "Does not count"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-text-secondary">Who sits it</dt>
            <dd>{audienceLines.join("; ")}</dd>
          </div>
        </dl>
        {termsEditable ? (
          <details className="mt-5 border-t border-border pt-5">
            <summary className="cursor-pointer text-sm font-medium text-primary">Edit the terms</summary>
            <div className="mt-4">
              <EditTermsForm
                assessmentId={assessment.id}
                status={assessment.status}
                terms={{
                  title: assessment.title,
                  instructions: assessment.instructions,
                  proctorMode: assessment.proctorMode,
                  affectsPlacementEligibility: assessment.affectsPlacementEligibility,
                  opensAtLocal: istLocalInput(assessment.opensAt),
                  closesAtLocal: istLocalInput(assessment.closesAt),
                  durationMinutes: Math.round(assessment.durationSec / 60),
                  maxAttempts: assessment.maxAttempts,
                  maxFocusWarnings: assessment.maxFocusWarnings,
                  onLimit: assessment.onLimit,
                  strictMode: assessment.strictMode,
                  refuseOutsidePaste: assessment.refuseOutsidePaste,
                  sitInPopup: assessment.sitInPopup,
                }}
              />
            </div>
          </details>
        ) : (
          <p className="mt-4 text-xs text-text-secondary">
            {assessment.status === "CLOSED"
              ? "Closed: these are the terms it was sat under. Reopen it to change them."
              : "Archived: nothing here changes any more."}
          </p>
        )}
        <div className="mt-5 border-t border-border pt-5">
          <StatusButtons assessmentId={assessment.id} status={assessment.status} />
        </div>
      </Card>

      {/**
        * The proctor code (trial-run request): a code read out in the
        * room, typed by each candidate on the readiness page before the
        * clock starts. Optional, and changeable until the paper is
        * archived.
        */}
      <Card className="mb-6 p-5">
        <CardHeader title="Proctor code" subtitle="A code candidates must type before they can start." />
        <div className="mt-4">
          <ProctorCodePanel
            assessmentId={assessment.id}
            code={assessment.proctorCode}
            archived={assessment.status === "ARCHIVED"}
          />
        </div>
      </Card>

      {/**
        * Who sits it (December 2026): everybody, or any mix of named
        * cohorts and classes. Editable until the paper is closed, like the
        * terms; the database keeps a closed paper's audience besides.
        */}
      <Card className="mb-6 p-5">
        <CardHeader
          title="Who sits it"
          subtitle="Everyone, or only chosen cohorts and classes. A candidate in any one of them may sit it."
        />
        <div className="mt-4">
          {termsEditable ? (
            <AudienceForm
              assessmentId={assessment.id}
              status={assessment.status}
              initial={{ everyone: audience.everyone, cohortIds: audience.cohortIds, classes: audience.classes }}
              cohorts={cohortOptions}
            />
          ) : (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm text-text">
                {audienceLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-text-secondary">
                {assessment.status === "CLOSED"
                  ? "Closed: this is who it was set for. Reopen it to change who sits it."
                  : "Archived: nothing here changes any more."}
              </p>
            </>
          )}
        </div>
      </Card>

      {/**
        * Which languages the paper is answered in (Phase 13a).
        *
        * Beside the terms rather than inside them, because unlike the
        * window and the clock it stays editable after publication: it
        * cannot move under anybody sitting (each attempt freezes its own
        * set) so the only thing an edit changes is what the next
        * candidate is offered.
        */}
      <Card className="mb-6 p-5">
        <CardHeader title="Languages" subtitle="What candidates may answer the programs in." />
        <div className="mt-4">
          <AssessmentLanguagesForm
            assessmentId={assessment.id}
            available={assessment.availableLanguages}
            selected={assessment.allowedLanguages}
            published={assessment.status !== "DRAFT"}
          />
        </div>
      </Card>

      <Card className="mb-6 p-5">
        <CardHeader title={`Questions (${assessment.problems.length})`} />
        <p className="mt-1 text-xs text-text-secondary">
          Each uses the problem&rsquo;s current published version; later edits to the problem do not change this paper.
        </p>
        {assessment.problems.some((p) => p.alternatives.length > 0) ? (
          <p className="mt-1 text-xs text-text-secondary">
            A question with more than one problem is a pool: each candidate gets one at random, worth the
            question&rsquo;s points.
          </p>
        ) : null}
        {assessment.problems.length === 0 ? (
          <div className="mt-4">
            <EmptyState title="No questions yet" description="An empty paper cannot be published." />
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-elevated text-xs uppercase tracking-wide text-text-secondary">
                <tr>
                  <th className={TD}>#</th>
                  <th className={TD}>Problem</th>
                  <th className={TD}>Revision</th>
                  <th className={TD}>Points</th>
                  {/* Phase 13c: the paper says what it accepts, a question
                      may ask for less of it. The column is drawn only when
                      there is more than one language to choose between. */}
                  {assessment.availableLanguages.length > 1 ? <th className={TD}>Answered in</th> : null}
                  {questionsEditable ? <th className={TD} /> : null}
                </tr>
              </thead>
              <tbody>
                {assessment.problems.flatMap((p) => [
                  <tr key={p.id} className={p.alternatives.length > 0 ? "" : "border-b border-border last:border-0"}>
                    <td className={`${TD} tabular-nums`}>{p.position}</td>
                    <td className={TD}>
                      <Link href={`/problems/${p.slug}`} className="text-primary hover:underline">
                        {p.displayCode} {p.title}
                      </Link>
                      {p.bankGroup !== null ? (
                        <span className="ml-2 align-middle">
                          <Badge tone="success">
                            Random set: {setSize.get(p.bankGroup)?.questions} of {setSize.get(p.bankGroup)?.problems}
                          </Badge>
                        </span>
                      ) : p.alternatives.length > 0 ? (
                        <span className="ml-2 align-middle">
                          <Badge tone="info">Pool of {p.alternatives.length + 1}</Badge>
                        </span>
                      ) : null}
                    </td>
                    <td className={`${TD} tabular-nums`}>r{p.revision}</td>
                    <td className={`${TD} tabular-nums`}>
                      {questionsEditable ? (
                        <QuestionPointsForm
                          assessmentProblemId={p.id}
                          position={p.position}
                          points={p.points}
                          inSet={p.bankGroup !== null}
                        />
                      ) : (
                        p.points
                      )}
                    </td>
                    {assessment.availableLanguages.length > 1 ? (
                      <td className={TD}>
                        <QuestionLanguagesForm
                          assessmentProblemId={p.id}
                          position={p.position}
                          paper={paperLanguages}
                          selected={p.allowedLanguages}
                        />
                      </td>
                    ) : null}
                    {questionsEditable ? (
                      <td className={TD}>
                        <div className="flex flex-wrap gap-2">
                          <RemoveQuestionButton assessmentProblemId={p.id} />
                          {p.bankGroup !== null && setSize.get(p.bankGroup)?.first === p.id ? (
                            <SplitRandomSetButton assessmentProblemId={p.id} />
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>,
                  // Question pools: the other problems this number may be
                  // drawn from, under it, sharing its points and languages.
                  ...p.alternatives.map((a, i) => (
                    <tr
                      key={a.id}
                      className={i === p.alternatives.length - 1 ? "border-b border-border last:border-0" : ""}
                    >
                      <td className={`${TD} text-xs text-text-secondary`}>or</td>
                      <td className={TD}>
                        <Link href={`/problems/${a.slug}`} className="text-primary hover:underline">
                          {a.displayCode} {a.title}
                        </Link>
                      </td>
                      <td className={`${TD} tabular-nums`}>r{a.revision}</td>
                      <td className={`${TD} text-xs text-text-secondary`}>same</td>
                      {assessment.availableLanguages.length > 1 ? (
                        <td className={`${TD} text-xs text-text-secondary`}>same</td>
                      ) : null}
                      {questionsEditable ? (
                        <td className={TD}>
                          <RemoveAlternativeButton alternativeId={a.id} />
                        </td>
                      ) : null}
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>
        )}
        {questionsEditable ? (
          <>
            <div className="mt-5 border-t border-border pt-5">
              <AddQuestionForm assessmentId={assessment.id} nextPosition={nextPosition} />
            </div>
            {/**
              * Random sets (trial-run request): "give a list of questions
              * and hand each candidate n of them at random, without
              * repetition". Made from questions already on the paper.
              */}
            <details className="mt-5 border-t border-border pt-5">
              <summary className="cursor-pointer text-sm font-medium text-primary">
                Make a random set (each candidate gets n of these questions)
              </summary>
              <div className="mt-4">
                <MakeRandomSetForm
                  assessmentId={assessment.id}
                  questions={assessment.problems
                    .filter((p) => p.bankGroup === null)
                    .map((p) => ({
                      id: p.id,
                      position: p.position,
                      label: `${p.displayCode} ${p.title}`,
                      problems: 1 + p.alternatives.length,
                      points: p.points,
                    }))}
                />
              </div>
            </details>
          </>
        ) : (
          <p className="mt-4 text-xs text-text-secondary">
            {assessment.status === "DRAFT" || assessment.status === "PUBLISHED"
              ? "Somebody has already sat this paper, so its questions are fixed."
              : "Questions are fixed once the paper is open for candidates."}
          </p>
        )}
      </Card>

      <Card className="mb-6 p-5">
        <CardHeader title={`Multiple-choice questions (${assessment.mcqs.length})`} />
        <p className="mt-1 text-xs text-text-secondary">
          One mark for the right option, no negative marking. Options are shuffled per candidate.
        </p>
        {assessment.mcqs.length === 0 ? (
          <div className="mt-4">
            <EmptyState title="No multiple-choice questions" description="A paper may be all code, all questions, or a mix." />
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-elevated text-xs uppercase tracking-wide text-text-secondary">
                <tr>
                  <th className={TD}>#</th>
                  <th className={TD}>Question</th>
                  <th className={TD}>Answer</th>
                  <th className={TD}>Marks</th>
                  {questionsEditable ? <th className={TD} /> : null}
                </tr>
              </thead>
              <tbody>
                {assessment.mcqs.map((m) => (
                  <tr key={m.id} className="border-b border-border last:border-0">
                    <td className={`${TD} tabular-nums`}>{m.position}</td>
                    <td className={TD}>
                      <span className="block max-w-prose">{m.stem}</span>
                      <span className="mt-1 block text-xs text-text-secondary">{m.options.length} options</span>
                      {questionsEditable ? (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-medium text-primary">Edit</summary>
                          <div className="mt-3">
                            <EditMcqForm mcq={m} />
                          </div>
                        </details>
                      ) : null}
                    </td>
                    {/* The author needs to see which one they marked right;
                        this page is staff-only and the candidate's view has
                        no field for it at all. */}
                    <td className={TD}>{m.options[m.correctIndex] ?? "—"}</td>
                    <td className={`${TD} tabular-nums`}>{m.points}</td>
                    {questionsEditable ? (
                      <td className={TD}>
                        <RemoveMcqButton assessmentMcqId={m.id} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {questionsEditable ? (
          <div className="mt-5 border-t border-border pt-5">
            <AddMcqForm assessmentId={assessment.id} nextPosition={nextPosition} />
          </div>
        ) : null}
      </Card>

      <Card className="p-5">
        <CardHeader title={`Halls (${assessment.sessions.length})`} />
        <p className="mt-1 text-xs text-text-secondary">
          {needsAllowlist
            ? "A lab-supervised sitting needs a hall. Machines outside the hall's network allowlist are refused."
            : "Optional for this mode. A hall lets you invigilate the sitting, and if you list its networks, machines outside them are refused."}
        </p>
        {assessment.sessions.length > 0 ? (
          <div className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-elevated text-xs uppercase tracking-wide text-text-secondary">
                <tr>
                  <th className={TD}>Hall</th>
                  <th className={TD}>Window</th>
                  <th className={TD}>Seats</th>
                  <th className={TD}>Networks</th>
                  <th className={TD}>Seated</th>
                </tr>
              </thead>
              <tbody>
                {assessment.sessions.map((s) => (
                  <tr key={s.id} className="border-b border-border last:border-0">
                    <td className={TD}>
                      <Link href={`/admin/invigilate/${s.id}`} className="text-primary hover:underline">
                        {s.label}
                      </Link>
                      {s.room ? <div className="text-xs text-muted">{s.room}</div> : null}
                    </td>
                    <td className={TD}>
                      {formatCampusDateTime(s.startsAt)} → {formatCampusDateTime(s.endsAt)}
                    </td>
                    <td className={`${TD} tabular-nums`}>{s.capacity}</td>
                    <td className={`${TD} font-mono text-xs`}>{s.allowedCidrs.join(", ") || "any"}</td>
                    <td className={`${TD} tabular-nums`}>{s.seated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {assessment.status === "CLOSED" || assessment.status === "ARCHIVED" ? null : (
          <div className="mt-5 border-t border-border pt-5">
            <ScheduleHallForm assessmentId={assessment.id} needsAllowlist={needsAllowlist} />
          </div>
        )}
      </Card>

      {/**
        * The Safe Exam Browser keys (Phase 12z), on a kiosk paper only.
        *
        * The last link in the chain: 12y.8 generates the .seb file and the
        * readiness page hands it to SEB, SEB sends `sha256(url + key)` on
        * every request, and this is where the key it is compared against
        * is saved. Without it a kiosk paper refuses every candidate with
        * "no exam keys have been configured" — which is correct, and was
        * uncurable through the product.
        *
        * Beside the halls because that is where the person who needs it
        * already is, and one form per hall because the keys rotate per
        * sitting: `sebKeysFor` prefers a hall's own over the college's.
        */}
      {assessment.proctorMode === "KIOSK_SEB" ? (
        <Card className="mb-6 p-5">
          <CardHeader title="Safe Exam Browser keys" />
          <p className="mt-1 text-xs text-text-secondary">
            Copy the keys from SEB Config Tool. A hall&apos;s own keys win over the college&apos;s. With none set, the
            key of the file below is used.
          </p>
          {hallsOpenToForgery.length > 0 ? (
            <p className="mt-2 rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning">
              No Browser Exam Key for {hallsOpenToForgery.join(", ")}. Without one, an ordinary browser can pass the
              check. Save the Browser Exam Key from SEB Config Tool.
            </p>
          ) : null}
          <p className="mt-2 text-xs text-text-secondary">
            The file candidates are given:{" "}
            <a className="text-primary underline-offset-2 hover:underline" href={`/api/exam/seb-config/${assessment.slug}`}>
              {assessment.slug}.seb
            </a>
          </p>
          <div className="mt-4 space-y-4">
            {assessment.sessions.length === 0 ? (
              <p className="rounded-lg border border-border p-3 text-sm text-text-secondary">
                No hall is scheduled yet, and keys belong to a hall. Schedule one above and its boxes appear here.
              </p>
            ) : null}
            <p className="text-xs text-muted">
              {/* Said plainly rather than pointing at a screen that does not
                  exist: the college-wide fallback predates this form and is
                  still read, but nothing in the product writes it. */}
              A hall with no keys of its own falls back to the college-wide pair, which is{" "}
              {assessment.sebCollegeKeys.configKey ? "set" : "not set"} — that one has no screen yet, so set each
              hall&apos;s own here.
            </p>
            {assessment.sessions.map((session) => (
              <SebKeysForm
                key={session.id}
                scope={{ kind: "hall", examSessionId: session.id }}
                label={`${session.label}${session.room ? ` · ${session.room}` : ""}`}
                configKeySet={session.sebKeys.configKey}
                browserExamKeySet={session.sebKeys.browserExamKey}
              />
            ))}
          </div>
        </Card>
      ) : null}

      {/**
        * Setting the same paper again (Phase 13l), last on the page
        * because it is the thing somebody does after they have read the
        * rest of it and decided this is the paper they want.
        */}
      <Card className="mb-6 p-5">
        <CardHeader
          title="Set this paper again"
          subtitle="For the other section, next year's batch, or a re-sit."
        />
        <div className="mt-3">
          <DuplicateAssessmentForm
            assessmentId={assessment.id}
            title={assessment.title}
            questions={assessment.problems.length + assessment.mcqs.length}
            halls={assessment.sessions.length}
          />
        </div>
      </Card>
    </div>
  );
}
