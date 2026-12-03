import "server-only";
import type { Db, DbTx } from "@recx/db";
import { db } from "@/lib/db";

/**
 * Is this student sitting a paper that contains this problem, right now?
 *
 * An assessment question (and every pool alternative) is pinned from a
 * published problem, and pinning does not take it out of the practice
 * catalogue. So a candidate in a sitting that runs in an ordinary browser
 * could open the same problem at /problems/<slug> in another tab and get
 * the platform's own oracle on it: fully judged submits against the same
 * hidden tests, hints, the editorial and the AI helper.
 *
 * Derived from the rows on the server, never passed: a live attempt
 * (IN_PROGRESS, or DISCONNECTED and still resumable) on an assessment whose
 * questions or pool alternatives include any version of the problem. The
 * whole pool counts, not only the alternative this candidate drew, because
 * the other alternatives answer the same question number.
 *
 * Callers: the help chokepoint (lib/help/access.ts) treats the problem as
 * ASSESSMENT, so hints, the editorial, the AI helper and the discussion are
 * closed; the practice Submit and Run actions (server/actions/judge.ts)
 * refuse; the workspace page says why.
 */

export const LIVE_ATTEMPT_STATUSES = ["IN_PROGRESS", "DISCONNECTED"] as const;

export const IN_SITTING_MESSAGE =
  "This problem is part of a paper you are sitting. Answer it in the paper; practice opens again when the paper ends.";

export async function problemInLiveSitting(userId: string, problemId: string, client: Db | DbTx = db): Promise<boolean> {
  const attempt = await client.assessmentAttempt.findFirst({
    where: {
      userId,
      status: { in: [...LIVE_ATTEMPT_STATUSES] },
      assessment: {
        OR: [
          { problems: { some: { problemVersion: { problemId } } } },
          { poolEntries: { some: { problemVersion: { problemId } } } },
        ],
      },
    },
    select: { id: true },
  });
  return attempt !== null;
}
