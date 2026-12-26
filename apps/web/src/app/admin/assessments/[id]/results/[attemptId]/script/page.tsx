import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardBody, CardHeader, EmptyState } from "@recx/design";
import { formatMarks } from "@recx/shared";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { formatCampusDateTime } from "@/lib/help/copy";
import { LiveRefresh } from "@/components/admin/assessments/live-refresh";
import {
  getAttemptScript,
  type ScriptAnswer,
  type ScriptHistory,
} from "@/server/queries/admin-attempt-script";

export const metadata: Metadata = { title: "Answer script" };

/**
 * One candidate's answer script (Phase 13h.1).
 *
 * The marked paper, in the candidate's own numbering: what they were
 * asked, what they answered, and what it earned. See
 * `src/server/queries/admin-attempt-script.ts` for why it exists, why its
 * marks wait for the sitting to end while its code does not, and why every
 * open writes an audit row.
 *
 * No band and no integrity score, as everywhere beside a mark (SPEC §5):
 * what was watched during the sitting is one click away on the audit page,
 * and the verdict is on `/admin/integrity`, where a human reaches it with
 * the reasoning beside them.
 */

const OUTCOME: Record<string, { label: string; tone: "default" | "info" | "success" | "warning" | "danger" }> = {
  correct: { label: "Right", tone: "success" },
  wrong: { label: "Wrong", tone: "danger" },
  blank: { label: "Left blank", tone: "default" },
  corrupt: { label: "Not recorded properly", tone: "warning" },
  accepted: { label: "Accepted", tone: "success" },
  partial: { label: "Partly right", tone: "info" },
  rejected: { label: "Not accepted", tone: "danger" },
  pending: { label: "Still being judged", tone: "warning" },
  unjudged: { label: "The judge failed on it", tone: "warning" },
  // Phase 13i: moderated after the paper, which overrides what they wrote.
  awarded: { label: "Awarded to everyone", tone: "info" },
  dropped: { label: "Withdrawn from the paper", tone: "warning" },
};

function Marks({ answer }: { answer: ScriptAnswer }) {
  return (
    <span className="tabular-nums text-sm">
      <strong>{formatMarks(answer.points)}</strong>
      <span className="text-muted"> / {formatMarks(answer.maxPoints)}</span>
    </span>
  );
}

export default async function AttemptScriptPage({
  params,
}: {
  params: Promise<{ id: string; attemptId: string }>;
}) {
  const { user, scope } = await requireAdminScopePage();
  const { id, attemptId } = await params;
  const script = await getAttemptScript(user.id, scope, attemptId);
  if (!script || script.assessmentId !== id) notFound();

  return (
    <div className="max-w-4xl space-y-6">
      <header className="space-y-2">
        <Link
          href={`/admin/assessments/${id}/results`}
          className="text-sm text-primary underline-offset-2 hover:underline"
        >
          ← {script.assessmentTitle} · results
        </Link>
        <h1 className="font-display text-2xl font-bold tracking-tight">
          {script.name} <span className="font-mono text-base font-normal text-muted">{script.collegeId}</span>
        </h1>
        <p className="text-sm text-text-secondary">
          Answer script · {script.status.replace(/_/g, " ").toLowerCase()}
          {script.attemptNumber > 1 ? ` · attempt ${script.attemptNumber}` : ""} · started{" "}
          {formatCampusDateTime(script.startedAt)}
          {script.submittedAt ? ` · handed in ${formatCampusDateTime(script.submittedAt)}` : " · not handed in"}
          {script.hall ? ` · ${script.hall}${script.seatLabel ? ` · ${script.seatLabel}` : ""}` : ""}
        </p>
        <p className="text-sm">
          <Link
            href={`/admin/assessments/${id}/results/${script.attemptId}`}
            className="text-primary underline-offset-2 hover:underline"
          >
            What was watched during this sitting →
          </Link>
        </p>
        <p className="rounded-lg border border-border p-3 text-xs text-text-secondary">
          Opening this page is recorded in the audit log. Questions are in the order this candidate saw them.
        </p>
        {/* A live sitting's code changes as it is written; refreshing
            re-reads it, and each refresh is its own audited read. */}
        {!script.finished ? <LiveRefresh active seconds={30} /> : null}
      </header>

      {!script.finished ? (
        script.history.length === 0 ? (
          <EmptyState
            title="This paper is still being sat"
            description="Nothing has been written yet. The candidate's code appears here as soon as it is saved."
          />
        ) : (
          <>
            <p className="rounded-lg border border-info/40 bg-info-subtle p-3 text-sm">
              <strong>Still being sat.</strong> This is the code as it is being written, and every &ldquo;Submit
              code&rdquo; check with its verdict. A check is not the mark: the paper is marked on what is handed in,
              when it is.
            </p>
            <History history={script.history} />
          </>
        )
      ) : script.layoutUnreadable ? (
        <EmptyState
          title="The stored paper will not parse"
          description="This sitting's stored paper is damaged, so it cannot be shown and this candidate's marks are incomplete."
        />
      ) : script.answers.length === 0 ? (
        <EmptyState
          title="Nothing was recorded for this sitting"
          description="The paper's questions are no longer the ones this candidate was shown, or the sitting ended before anything was stored."
        />
      ) : (
        <>
          <p className="text-sm">
            <strong className="tabular-nums">{formatMarks(script.points)}</strong>
            <span className="text-muted"> / {formatMarks(script.maxPoints)}</span> over{" "}
            {script.answers.length} {script.answers.length === 1 ? "question" : "questions"}.{" "}
            <span className="text-muted">
              A question still being judged earns nothing yet and is not a zero.
            </span>
          </p>

          {script.answers.map((answer) => {
            const outcome = OUTCOME[answer.outcome] ?? { label: answer.outcome, tone: "default" as const };
            return (
              <Card key={`${answer.kind}-${answer.position}`}>
                <CardHeader
                  title={`Question ${answer.position}${
                    answer.kind === "coding" ? ` · ${answer.displayCode} ${answer.title}` : " · choice"
                  }`}
                  subtitle={`Written as question ${answer.sourcePosition} on the paper`}
                  action={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone={outcome.tone}>{outcome.label}</Badge>
                      <Marks answer={answer} />
                    </span>
                  }
                />
                <CardBody>
                  {/* Phase 13i: said before the answer, because it decides
                      what the answer is worth. */}
                  {answer.moderation !== "NONE" ? (
                    <p className="mb-3 rounded-lg border border-info/40 bg-info-subtle p-2 text-sm">
                      <strong>
                        {answer.moderation === "DROPPED"
                          ? "Withdrawn from the paper after it was sat."
                          : "Awarded to every candidate after the paper was sat."}
                      </strong>{" "}
                      {answer.moderation === "DROPPED"
                        ? "It counts for nobody and its marks are out of the total."
                        : "Everybody has its full marks whatever they answered."}
                      {answer.moderationReason ? (
                        <span className="mt-1 block text-text-secondary">{answer.moderationReason}</span>
                      ) : null}
                    </p>
                  ) : null}
                  {answer.kind === "mcq" ? (
                    <>
                      <p className="whitespace-pre-wrap text-sm text-text">{answer.stem}</p>
                      <ul className="mt-3 space-y-1.5">
                        {answer.options.map((option, index) => (
                          <li
                            key={index}
                            className={`flex items-start gap-2 rounded-lg border p-2 text-sm ${
                              option.chosen
                                ? option.correct
                                  ? "border-success/50 bg-success-subtle"
                                  : "border-danger/50 bg-danger-subtle"
                                : option.correct
                                  ? "border-success/40"
                                  : "border-border"
                            }`}
                          >
                            <span className="min-w-0 flex-1 whitespace-pre-wrap">{option.text}</span>
                            {option.chosen ? <Badge tone="info">Their answer</Badge> : null}
                            {option.correct ? <Badge tone="success">Correct</Badge> : null}
                          </li>
                        ))}
                      </ul>
                      {answer.outcome === "corrupt" ? (
                        <p className="mt-3 rounded-lg border border-warning/40 bg-warning-subtle p-2 text-sm">
                          The stored answer is not one of the options shown. It is not scored as wrong; it needs a
                          person.
                        </p>
                      ) : null}
                      {answer.explanation ? (
                        <p className="mt-3 text-sm text-text-secondary">
                          <strong>Author&apos;s note:</strong> {answer.explanation}
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <dl className="grid gap-3 text-sm sm:grid-cols-4">
                        <div>
                          <dt className="text-xs uppercase tracking-wide text-muted">Answered in</dt>
                          <dd className="mt-0.5">
                            {answer.language ? answer.language.label : <span className="text-muted">—</span>}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs uppercase tracking-wide text-muted">Accepted</dt>
                          <dd className="mt-0.5 text-xs">
                            {answer.accepted.length === 0 ? (
                              <span className="text-muted">any enabled language</span>
                            ) : (
                              answer.accepted.map((l) => l.shortLabel).join(", ")
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs uppercase tracking-wide text-muted">Tests passed</dt>
                          <dd className="mt-0.5 tabular-nums">
                            {answer.totalCases > 0 ? (
                              `${answer.passedCases} / ${answer.totalCases}`
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs uppercase tracking-wide text-muted">Handed in</dt>
                          <dd className="mt-0.5 text-xs">
                            {answer.handedInAt ? (
                              <>
                                {formatCampusDateTime(answer.handedInAt)}
                                {answer.handedIn > 1 ? (
                                  <span className="block text-muted">
                                    {answer.handedIn} times; the last one counts
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-muted">never</span>
                            )}
                          </dd>
                        </div>
                      </dl>

                      <p className="mt-3 text-xs">
                        <Link
                          href={`/problems/${answer.slug}`}
                          className="text-primary underline-offset-2 hover:underline"
                        >
                          The question as it was set →
                        </Link>
                      </p>

                      {answer.compileOutput ? (
                        <div className="mt-3">
                          <p className="text-xs uppercase tracking-wide text-muted">What the compiler said</p>
                          <pre className="mt-1 max-h-48 overflow-auto rounded-lg border border-border bg-elevated p-2 font-mono text-xs whitespace-pre-wrap">
                            {answer.compileOutput}
                          </pre>
                        </div>
                      ) : null}

                      {answer.source === null ? (
                        <p className="mt-3 text-sm text-muted">
                          {answer.purged
                            ? "The program was deleted under the retention policy; the verdict above remains."
                            : "Nothing was handed in for this question."}
                        </p>
                      ) : (
                        <div className="mt-3">
                          <p className="text-xs uppercase tracking-wide text-muted">
                            Their program{" "}
                            <span className="normal-case tabular-nums">({answer.sourceBytes} bytes)</span>
                          </p>
                          <pre className="mt-1 max-h-[32rem] overflow-auto rounded-lg border border-border bg-elevated p-3 font-mono text-xs">
                            <code>{answer.source}</code>
                          </pre>
                        </div>
                      )}
                    </>
                  )}
                </CardBody>
              </Card>
            );
          })}

          {script.history.some((h) => h.revisionCount > 0 || h.checks.length > 0) ? (
            <>
              <h2 className="pt-2 font-display text-lg font-semibold">How it was written</h2>
              <p className="text-sm text-text-secondary">
                Every save that changed the code, every run and every &ldquo;Submit code&rdquo; check, newest first.
                Kept for 30 days after the sitting.
              </p>
              <History history={script.history} />
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

const TRIGGER_LABEL: Record<ScriptHistory["revisions"][number]["trigger"], string> = {
  SAVE: "Saved",
  RUN: "Ran the samples",
  CHECK: "Submit code",
  HAND_IN: "Handed in",
};

const CHECK_OUTCOME: Record<string, { label: string; tone: "default" | "info" | "success" | "warning" | "danger" }> = {
  AC: { label: "Passed every test", tone: "success" },
  PARTIAL: { label: "Partly passed", tone: "info" },
  IE: { label: "The judge failed", tone: "warning" },
};

/** Minutes and seconds into the sitting. */
function into(atMs: number): string {
  const total = Math.floor(atMs / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")} in`;
}

function History({ history }: { history: readonly ScriptHistory[] }) {
  return (
    <>
      {history.map((question) => (
        <Card key={question.position}>
          <CardHeader
            title={`Question ${question.position} · ${question.displayCode} ${question.title}`}
            subtitle={`Written as question ${question.sourcePosition} on the paper`}
          />
          <CardBody>
            <div className="space-y-4">
              <section>
                <h3 className="text-xs uppercase tracking-wide text-muted">Their code now</h3>
                {question.latest === null ? (
                  <p className="mt-1 text-sm text-muted">Not touched yet.</p>
                ) : (
                  <>
                    <p className="mt-1 text-xs text-text-secondary">
                      {question.latest.language?.label ?? "Unknown language"} · saved{" "}
                      {formatCampusDateTime(question.latest.savedAt)}
                    </p>
                    <pre className="mt-1 max-h-[28rem] overflow-auto rounded-lg border border-border bg-elevated p-3 font-mono text-xs">
                      <code>{question.latest.source}</code>
                    </pre>
                  </>
                )}
              </section>

              <section>
                <h3 className="text-xs uppercase tracking-wide text-muted">
                  &ldquo;Submit code&rdquo; checks ({question.checks.length})
                </h3>
                {question.checks.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">None.</p>
                ) : (
                  <ul className="mt-1 space-y-2">
                    {question.checks.map((check, index) => {
                      const finished = check.status === "DONE" || check.status === "INTERNAL_ERROR";
                      const outcome = !finished
                        ? { label: "Being judged", tone: "warning" as const }
                        : (CHECK_OUTCOME[check.verdict ?? "IE"] ?? {
                            label: `Not accepted (${check.verdict})`,
                            tone: "danger" as const,
                          });
                      return (
                        <li key={index} className="rounded-lg border border-border p-2 text-sm">
                          <span className="flex flex-wrap items-center gap-2">
                            <Badge tone={outcome.tone}>{outcome.label}</Badge>
                            {finished && check.totalCases > 0 ? (
                              <span className="tabular-nums text-xs">
                                {check.passedCases} / {check.totalCases} tests
                              </span>
                            ) : null}
                            <span className="text-xs text-muted">
                              {formatCampusDateTime(check.at)}
                              {check.language ? ` · ${check.language.shortLabel}` : ""}
                            </span>
                          </span>
                          {check.compileOutput ? (
                            <pre className="mt-2 max-h-32 overflow-auto rounded border border-border bg-elevated p-2 font-mono text-xs whitespace-pre-wrap">
                              {check.compileOutput}
                            </pre>
                          ) : null}
                          {check.source !== null ? (
                            <details className="mt-2">
                              <summary className="cursor-pointer text-xs text-primary">The code it checked</summary>
                              <pre className="mt-1 max-h-[24rem] overflow-auto rounded border border-border bg-elevated p-2 font-mono text-xs">
                                <code>{check.source}</code>
                              </pre>
                            </details>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section>
                <h3 className="text-xs uppercase tracking-wide text-muted">
                  History ({question.revisionCount})
                </h3>
                {question.revisions.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">Nothing kept yet.</p>
                ) : (
                  <ul className="mt-1 space-y-1">
                    {question.revisions.map((revision, index) => (
                      <li key={index}>
                        <details className="rounded border border-border px-2 py-1">
                          <summary className="cursor-pointer text-xs">
                            <strong>{TRIGGER_LABEL[revision.trigger]}</strong>{" "}
                            <span className="text-muted">
                              {into(revision.atMs)} · {formatCampusDateTime(revision.at)}
                              {revision.language ? ` · ${revision.language.shortLabel}` : ""}
                            </span>
                          </summary>
                          <pre className="mt-1 max-h-[24rem] overflow-auto rounded border border-border bg-elevated p-2 font-mono text-xs">
                            <code>{revision.source}</code>
                          </pre>
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
                {question.revisionCount > question.revisions.length ? (
                  <p className="mt-1 text-xs text-muted">
                    The newest {question.revisions.length} of {question.revisionCount} are shown.
                  </p>
                ) : null}
              </section>
            </div>
          </CardBody>
        </Card>
      ))}
    </>
  );
}
