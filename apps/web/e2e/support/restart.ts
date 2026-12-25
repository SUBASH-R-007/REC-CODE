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

const TIMEOUT_RETRIES = 1;
const TIMED_OUT = /(page\.goto|apiRequestContext\.\w+): Timeout \d+ms exceeded/;

/**
 * Run `attempt`, tolerating the development server restarting under it.
 * `openPage` and `postRefused` are the two callers.
 *
 * Connection-level failures are retried while the budget lasts.
 *
 * A TIMEOUT is retried ONCE, and no more. The original rule here was that a
 * timeout is never retried — a page that takes too long is a finding, and
 * this must not turn one into a pass. Run 40657487686 showed the other half
 * of it: a restart does not always arrive as a connection error. A
 * navigation already in flight when the server goes down can sit there until
 * the navigation timeout instead, and that run lost `/account/reactivate`
 * and `/admin/accommodations` to `Timeout 180000ms exceeded` with "Server is
 * approaching the used memory threshold, restarting..." in the server log
 * beside them.
 *
 * One retry separates the two cases without hiding either: a page that
 * genuinely hangs hangs twice and still fails, costing one extra timeout,
 * while a page caught by a restart passes on the second attempt. Anything
 * else — including an assertion later in the test — is rethrown untouched.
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
        console.log(`[e2e] ${what}: ${firstLine}; one retry, in case the server restarted under it`);
      } else {
        if (!SERVER_WENT_AWAY.test(message) || Date.now() >= deadline) throw error;
        console.log(`[e2e] ${what}: the server went away (${firstLine}); retry ${tries}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

/**
 * Not the 20 s `actionTimeout` a request inherits. Runs 51772304281 and
 * 51797210512 (2026-12-25) each lost one POST to it while the page load
 * beside it took 25 s and passed: the dev server had stalled. How fast a
 * refusal arrives is not what these tests check.
 */
const REQUEST_MS = 60_000;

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
  return throughRestart(`POST ${path}`, () => request.post(path, { timeout: REQUEST_MS, maxRedirects: 0, ...options }));
}
