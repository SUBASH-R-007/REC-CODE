/**
 * The request headers the middleware uses to hand a page render its own
 * path, query and method (lib/exam/request-url.ts says why).
 *
 * A file of their own because the middleware runs on the edge runtime and
 * should import nothing it does not need.
 */

/** The path and query of the request, as the middleware saw it. */
export const REQUEST_PATH_HEADER = "x-recx-request-path";
/** The method of the request, as the middleware saw it. */
export const REQUEST_METHOD_HEADER = "x-recx-request-method";
