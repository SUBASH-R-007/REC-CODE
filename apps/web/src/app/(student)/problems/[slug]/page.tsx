import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "@/components/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { ChevronLeft, Lock } from "lucide-react";
import { DifficultyBadge, EmptyState, Skeleton, SolveStatus } from "@recx/design";
import { aiUsable, getAiRuntime } from "@/lib/ai/settings";
import { hiddenSectionsFor, requireStudentSectionPage } from "@/lib/student-tabs";
import { db } from "@/lib/db";
import { LANGUAGE_COOKIE } from "@/lib/drafts/keys";
import { pickInitialLanguage } from "@/lib/drafts/merge";
import { loadServerDrafts } from "@/lib/drafts/server";
import { slugSchema } from "@/lib/judge/submit-schema";
import { CountsForContestChip } from "@/components/contests/counts-for-chip";
import { findLiveContestEntry } from "@/lib/contests/entry";
import { IN_SITTING_MESSAGE, problemInLiveSitting } from "@/lib/exam/live-sitting";
import { getProblemWorkspace } from "@/server/queries/problems";
import { HISTORY_LIMIT, recentSubmissions } from "@/server/queries/submissions";
import { ActivityTracker } from "@/components/help/activity-tracker";
import { myReportsFor } from "@/lib/problems/reports";
import { ReportDefect } from "@/components/problems/report-defect";
import { EditorialPanel } from "@/components/help/editorial-panel";
import { DiscussionPanel } from "@/components/discussion/discussion-panel";
import { AssistantPanel } from "@/components/help/assistant-panel";
import { HintsPanel } from "@/components/help/hints-panel";
import { BookmarkButton } from "@/components/problems/bookmark-button";
import { WorkspaceFrame } from "@/components/shell/workspace-frame";
import { ProblemDescription } from "@/components/workspace/problem-description";
import { SubmissionsTab } from "@/components/workspace/submissions-tab";
import { readEditorPrefs } from "@/components/profile/settings-schema";
import { Workspace } from "@/components/workspace/workspace";
import { headers } from "next/headers";
import { currentSessionId } from "@/lib/auth/session";
import { pageRequest } from "@/lib/exam/containment";
import { requestOrigin } from "@/lib/exam/request-url";
import { SEB_CONFIG_TOKEN_PARAM, problemSebConfigToken } from "@/lib/exam/seb-config-link";
import { env } from "@/lib/env";
import { checkProblemLockdown, problemLockdownBySlug } from "@/lib/problems/lockdown";
import { CloseExamBrowserButton } from "@/components/problems/close-exam-browser";
import { ProblemLockdownGate } from "@/components/problems/problem-lockdown-gate";
import { RestrictedMode } from "@/components/problems/restricted-mode";
import { mayOpenProblem } from "@/lib/problems/visibility";

type Params = { params: Promise<{ slug: string }> };

async function load(rawSlug: string) {
  const slug = slugSchema.safeParse(rawSlug);
  return slug.success ? getProblemWorkspace(slug.data) : null;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  // Unpublished problems do not leak their titles through metadata, and
  // neither do hidden or course-only ones (the page decides who sees them).
  const problem = await load(slug);
  if (!problem) return { title: "Problem not found" };
  const access = await problemLockdownBySlug(problem.slug);
  return { title: access?.visibility === "PUBLIC" ? problem.title : "Problem" };
}

function PanelSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

/**
 * The coding workspace (full-bleed: <WorkspaceFrame> drops the shell's
 * sidebar, gutters and width cap). Everything on the statement side is
 * server-rendered here and handed to the client <Workspace>; the editor,
 * console and drafts are client-side. Hints and the editorial come from the
 * help chokepoint (their panels stream in under Suspense).
 */
export default async function ProblemPage({ params }: Params) {
  const user = await requireStudentSectionPage("problems");
  const { slug } = await params;
  const problem = await load(slug);
  if (!problem) notFound();

  /**
   * A problem an admin hid, or a course-only problem this student has no
   * course for, is not found -- the same answer as an unknown slug, so the
   * page says nothing of it (lib/problems/visibility.ts). Read fresh.
   */
  const lock = await problemLockdownBySlug(problem.slug);
  if (!lock || !(await mayOpenProblem(user, { id: problem.id, visibility: lock.visibility }))) notFound();

  /**
   * A problem on a paper this student is sitting stays in the catalogue, so
   * the workspace refuses it until the paper ends: no editor, no history,
   * no help (lib/exam/live-sitting.ts). Submit, Run and the help chokepoint
   * refuse on their own as well; this is what the student sees.
   */
  if (await problemInLiveSitting(user.id, problem.id)) {
    return (
      <EmptyState
        icon={<Lock aria-hidden="true" />}
        title="Not available during your paper"
        description={IN_SITTING_MESSAGE}
        action={
          <Link href="/assessments" className="text-sm font-medium text-primary hover:underline">
            Go to assessments
          </Link>
        }
      />
    );
  }

  /**
   * A problem an admin has locked to Safe Exam Browser or REC Exam Browser
   * (December 2026) renders only in that browser; anywhere else the student
   * gets the way in and nothing of the problem but its title. Read fresh,
   * not from the problem cache, so a change applies on the next load.
   */
  const lockdown = lock.lockdown;
  if (lockdown === "SEB" || lockdown === "RECX") {
    const request = await pageRequest(`/problems/${problem.slug}`);
    const verdict = await checkProblemLockdown({
      request,
      userId: user.id,
      problem: { id: problem.id, slug: problem.slug, lockdown },
      pageRender: { sessionId: await currentSessionId() },
    });
    if (!verdict.ok) {
      const origin = requestOrigin(request, env().APP_URL);
      const userAgent = (await headers()).get("user-agent") ?? "";
      return (
        <ProblemLockdownGate
          mode={lockdown}
          slug={problem.slug}
          title={problem.title}
          sebConfigUrl={
            lockdown === "SEB"
              ? `${origin}/api/problems/seb-config/${problem.slug}?${SEB_CONFIG_TOKEN_PARAM}=${encodeURIComponent(problemSebConfigToken(problem.slug))}`
              : undefined
          }
          inSebWithoutKeys={lockdown === "SEB" && /\bSEB\//.test(userAgent) && verdict.detail === "absent"}
        />
      );
    }
  }

  const key = { userId: user.id, problemId: problem.id };
  const [history, serverDrafts, bookmark, progress, cookieStore, aiRuntime, contestEntry, myReports, hidden] = await Promise.all([
    recentSubmissions(user.id, problem.id),
    loadServerDrafts(user.id, problem.id),
    db.bookmark.findUnique({ where: { userId_problemId: key }, select: { problemId: true } }),
    db.userProblemStatus.findUnique({ where: { userId_problemId: key }, select: { status: true } }),
    cookies(),
    getAiRuntime(),
    /**
     * Whether a submission made here and now counts for a contest
     * (Phase 12q.3). The submit action asks the same question again, from
     * the rows, at the moment of submitting — this one is only what the
     * student is told, and a page can be left open until the clock runs
     * out, so the chip is a heads-up and never the authority.
     */
    findLiveContestEntry(db, { userId: user.id, problemId: problem.id, now: new Date() }),
    /**
     * This student's own defect reports on the live revision (Phase 16a).
     * Theirs only: somebody else's report is not their business, and a
     * count of "3 people think this is wrong" on a problem page is a
     * suggestion to stop trying.
     */
    myReportsFor(user.id, problem.id),
    // Sections a super-admin switched off for students: no bookmark toggle or contest chip for them.
    hiddenSectionsFor(user),
  ]);
  // Whether the Assistant tab exists at all. The setting read is cache()d
  // per request, so asking here and again inside the panel is one query.
  const assistantAvailable = aiUsable(aiRuntime);

  const languageKeys = problem.languages.map((l) => l.key);
  const initialLanguage = pickInitialLanguage({
    preferred: cookieStore.get(LANGUAGE_COOKIE)?.value ?? null,
    available: languageKeys,
    serverDrafts,
  });
  // Only this problem's offered languages travel to the browser.
  const drafts = serverDrafts.filter((d) => languageKeys.includes(d.language));

  const customHint = problem.signature
    ? `One value per line, in parameter order: ${problem.signature.params.map((p) => p.name).join(", ")}.`
    : "This text is passed to your program on standard input.";
  const solve = progress?.status === "SOLVED" ? "solved" : progress?.status === "ATTEMPTED" ? "attempted" : null;

  const header = (
    <>
      <Link
        href="/problems"
        className="inline-flex h-(--ws-ctl) items-center gap-1 rounded-lg px-2 text-sm font-medium text-text-secondary transition-colors hover:bg-primary-subtle hover:text-text"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        Problems
      </Link>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="min-w-0 truncate font-display text-lg font-bold tracking-tight">
          <span className="mr-2 hidden font-mono text-xs font-medium text-muted sm:inline">{problem.displayCode}</span>
          {problem.title}
        </h1>
        <DifficultyBadge difficulty={problem.difficulty} />
        <SolveStatus status={solve} />
        {contestEntry && !hidden.includes("contests") ? <CountsForContestChip entry={contestEntry} /> : null}
      </div>
      {lockdown === "RECX" ? <CloseExamBrowserButton /> : null}
      {hidden.includes("bookmarks") ? null : (
        <BookmarkButton
          problemId={problem.id}
          bookmarked={bookmark !== null}
          label={problem.title}
          className="h-(--ws-ctl)! w-(--ws-ctl)!"
        />
      )}
    </>
  );

  return (
    <WorkspaceFrame className="max-lg:[@media(min-height:480px)]:h-[calc(100dvh-var(--shell-top,3.5rem))]">
      <ActivityTracker problemId={problem.id} />
      {lockdown === "RESTRICTED" ? <RestrictedMode /> : null}
      <Workspace
        problemId={problem.id}
        slug={problem.slug}
        languages={problem.languages}
        interactive={problem.compareMode === "INTERACTIVE"}
        editBudget={problem.maxEditedLines}
        initialLanguage={initialLanguage}
        serverDrafts={drafts}
        sampleIndexes={problem.samples.map((s) => s.index)}
        defaultCustomInput={problem.samples[0]?.input ?? ""}
        customHint={customHint}
        header={header}
        submissionCount={history.length}
        editorPrefs={readEditorPrefs(user.editorPrefs)}
        panels={{
          description: (
            <ProblemDescription
              problem={problem}
              statementHtml={problem.statementHtml}
              // Phase 16a: inside the description's own landmark, under the
              // samples, because that is where a contradiction is noticed.
              footer={<ReportDefect problemId={problem.id} mine={myReports} />}
            />
          ),
          editorial: (
            <Suspense fallback={<PanelSkeleton />}>
              <EditorialPanel problemId={problem.id} versionId={problem.versionId} />
            </Suspense>
          ),
          submissions: <SubmissionsTab slug={problem.slug} rows={history} limit={HISTORY_LIMIT} />,
          hints: (
            <Suspense fallback={<PanelSkeleton />}>
              <HintsPanel problemId={problem.id} versionId={problem.versionId} />
            </Suspense>
          ),
          // The tab exists only when the assistant could actually answer: a
          // super-admin has it on and the deployment has a key. Omitting the
          // key omits the tab, rather than offering a button that refuses.
          ...(assistantAvailable
            ? {
                assistant: (
                  <Suspense fallback={<PanelSkeleton />}>
                    <AssistantPanel problemId={problem.id} />
                  </Suspense>
                ),
              }
            : {}),
          // Phase 12d. Always present in practice: the doubts half is open
          // to everybody, and the panel itself draws the lock over the
          // solutions half when the gate says so.
          discussion: (
            <Suspense fallback={<PanelSkeleton />}>
              <DiscussionPanel problemId={problem.id} />
            </Suspense>
          ),
        }}
      />
    </WorkspaceFrame>
  );
}
