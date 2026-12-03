import { REQUEST_METHOD_HEADER, REQUEST_PATH_HEADER } from "@/lib/exam/request-url-headers";

export { REQUEST_METHOD_HEADER, REQUEST_PATH_HEADER };

/**
 * The URL a browser actually asked for, which is what both exam browsers
 * sign — and which `request.url` is not.
 *
 * REC Exam Browser signs `METHOD + absolute URL` and Safe Exam Browser
 * hashes `absolute URL + key`, both over the address as the browser saw
 * it: the host it used, the path, AND the query string. The server
 * verified against something else, and each difference refused a genuine
 * browser:
 *
 *   1. **The host.** Next resolves `request.url` against its own idea of
 *      where it is listening, so a browser that reached the server as
 *      `127.0.0.1:3000` was verified as `localhost:3000`, and behind a
 *      proxy the same happens with any second hostname. Every signature
 *      "mismatched": Start, Run and the heartbeat were all refused.
 *   2. **The query, on a page.** A page render has no `Request`, so the
 *      attempt page rebuilt one from its pathname alone, and any page
 *      reached with a query string failed. The middleware now hands each
 *      render its own path, query and method as request headers
 *      (overwriting anything a client sent under those names).
 *
 * One case no server code can rebuild: an App Router re-fetch of a page
 * (`…/attempt?_rsc=…`). Next strips `_rsc` — and the router headers it is a
 * hash of — before middleware or a page can read them, so the URL the
 * browser signed is unknowable there. `containment.ts` handles that one for
 * page renders only (see `checkPageContainment`).
 *
 * Trying more than one URL is not a loosening. Each candidate is still
 * checked against a signature only the key holder can make, the nonce is
 * spent only once one verifies, and the person who could choose which host
 * to sign is the candidate, who already holds their own key.
 */

const first = (value: string | null): string | null => {
  const head = value?.split(",")[0]?.trim() ?? "";
  return head === "" ? null : head;
};

/** A path and query the middleware forwarded, if it is one (never a full URL). */
export function forwardedPath(headers: Headers): string | null {
  const value = headers.get(REQUEST_PATH_HEADER);
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.length > 8192) return null;
  return value;
}

/** A method the middleware forwarded, if it is a plain one. */
export function forwardedMethod(headers: Headers): string | null {
  const value = headers.get(REQUEST_METHOD_HEADER)?.trim().toUpperCase() ?? "";
  return /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(value) ? value : null;
}

/**
 * Every absolute URL this request could have been made as, most likely
 * first, without duplicates.
 *
 * The path and query are the request's own. The origin is, in order: the
 * forwarded host a proxy reported, the `Host` header the browser sent, the
 * origin `request.url` carries, and the deployment's `APP_URL`.
 */
export function requestUrlCandidates(request: Request, appUrl?: string | null): string[] {
  let reached: URL;
  try {
    reached = new URL(request.url);
  } catch {
    return [request.url];
  }
  const pathAndQuery = reached.pathname + reached.search;
  const proto = (first(request.headers.get("x-forwarded-proto")) ?? reached.protocol).replace(/:$/, "");

  const origins: string[] = [];
  const add = (origin: string | null) => {
    if (!origin) return;
    try {
      const normalised = new URL(origin).origin;
      if (normalised !== "null" && !origins.includes(normalised)) origins.push(normalised);
    } catch {
      // A malformed Host header is just not a candidate.
    }
  };
  const forwardedHost = first(request.headers.get("x-forwarded-host"));
  const host = first(request.headers.get("host"));
  if (forwardedHost) add(`${proto}://${forwardedHost}`);
  if (host) add(`${proto}://${host}`);
  add(reached.origin);
  if (appUrl) add(appUrl);

  return origins.map((origin) => origin + pathAndQuery);
}

/** The most likely origin: the one to write into a file a browser will open. */
export function requestOrigin(request: Request, appUrl?: string | null): string {
  const [best] = requestUrlCandidates(request, appUrl);
  try {
    return new URL(best ?? request.url).origin;
  } catch {
    return new URL(request.url).origin;
  }
}
