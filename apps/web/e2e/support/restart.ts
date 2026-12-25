import type { APIRequestContext, APIResponse } from "@playwright/test";

/**
 * Patterns in an error that mean the dev server went away, not that the
 * page is wrong. `next dev` restarts ITSELF when it approaches its memory
 * threshold — it says so: "⚠ Server is approaching the used memory
 * threshold, restarting..." — and a request in flight at that moment is
 * answered with nothing at all.
 */
const SERVER_WENT_AWAY =
  /ERR_EMPTY_RESPONSE|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_SOCKET_NOT_CONNECTED|socket hang up|ECONNREFUSED|ECONNRESET/;

/** How long to keep waiting for a restarting dev server before giving up. */
const RESTART_BUDGET_MS = process.env.CI ? 180_000 : 60_000;

/**
 * How long one attempt may take, and how many more follow a timeout.
 *
 * A request the restart swallows is never answered, however long it waits,
 * and the server is back within seconds: so give up on it early and ask
 * again. One attempt used to be the 180 s navigation timeout, with one
 * retry. That is most of a test's 300 s, and run 51809074423 lost
 * `/assessments` when its second attempt was cut short. Three attempts of
 * 60 s wait as long in all. Of 2,891 page tests on CI that no restart caught,
 * the slowest took 47 s with its scan included.
 *
 * Nor is it the 20 s `actionTimeout` a direct request inherits: runs
 * 51772304281 and 51797210512 each lost one POST to that while the page
 * load beside it took 25 s and passed.
 */
export const ATTEMPT_MS = 60_000;
const TIMEOUT_RETRIES = 2;
const TIMED_OUT = /(page\.goto|apiRequestContext\.\w+): Timeout \d+ms exceeded/;

/**
 * Run `attempt`, tolerating the development server restarting under it.
 * `openPage` and `postRefused` are the two callers.
 *
 * Connection-level failures are retried while the budget lasts.
 *
 * A TIMEOUT is retried TWICE, and no more. The original rule here was that a
 * timeout is never retried — a page that takes too long is a finding, and
 * this must not turn one into a pass. Run 40657487686 showed the other half
 * of it: a restart does not always arrive as a connection error. A
 * navigation already in flight when the server goes down can sit there until
 * the navigation timeout instead, and that run lost `/account/reactivate`
 * and `/admin/accommodations` to `Timeout 180000ms exceeded` with "Server is
 * approaching the used memory threshold, restarting..." in the server log
 * beside them.
 *
 * That separates the two cases without hiding either: a page that genuinely
 * hangs hangs every time and still fails, while a page caught by a restart
 * passes on a later attempt. Anything else — including an assertion later in
 * the test — is rethrown untouched.
 */
export async function throughRestart<T>(what: string, attempt: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + RESTART_BUDGET_MS;
  let timeoutsLeft = TIMEOUT_RETRIES;
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const firstLine = message.split("\n")[0];
      if (TIMED_OUT.test(message)) {
        if (timeoutsLeft <= 0) throw error;
        timeoutsLeft -= 1;
        console.log(`[e2e] ${what}: ${firstLine}; retry ${tries}, in case the server restarted under it`);
      } else {
        if (!SERVER_WENT_AWAY.test(message) || Date.now() >= deadline) throw error;
        console.log(`[e2e] ${what}: the server went away (${firstLine}); retry ${tries}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

/**
 * POST something the server must REFUSE, and return its answer.
 *
 * Only for a request that is refused, because it may be sent twice: when the
 * connection drops, nobody can tell whether the server acted on it first.
 * An answer is never retried, whatever its status, so a request that is
 * wrongly accepted still fails the test at once.
 */
export function postRefused(
  request: APIRequestContext,
  path: string,
  options: NonNullable<Parameters<APIRequestContext["post"]>[1]>,
): Promise<APIResponse> {
  return throughRestart(`POST ${path}`, () => request.post(path, { timeout: ATTEMPT_MS, maxRedirects: 0, ...options }));
}
