import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { request } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postRefused } from "../e2e/support/restart";

/**
 * The end-to-end suite's retry rules, against a real server and Playwright's
 * real errors: the rules match on error text, so a stub would prove nothing.
 */
let server: Server | null = null;
let seen = 0;

/** `answers[n]` handles request n; the last one handles the rest. */
async function post(answers: RequestListener[], timeout = 5_000) {
  server = createServer((req, res) => answers[Math.min(seen++, answers.length - 1)]!(req, res));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const context = await request.newContext({ baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  try {
    return (await postRefused(context, "/api/x", { data: "{}", timeout })).status();
  } finally {
    await context.dispose();
  }
}
const drop: RequestListener = (req) => void req.socket.destroy();
const hang: RequestListener = () => undefined;
const answer =
  (status: number): RequestListener =>
  (_req, res) =>
    void res.writeHead(status).end("{}");

describe("postRefused", () => {
  beforeEach(() => {
    seen = 0;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
    server = null;
  });

  it("asks again when the connection drops", async () => {
    expect(await post([drop, drop, answer(403)])).toBe(403);
    expect(seen).toBe(3);
  });

  it("asks again after a timeout, twice", async () => {
    expect(await post([hang, hang, answer(403)], 500)).toBe(403);
    expect(seen).toBe(3);
  });

  it("fails when the server really hangs", async () => {
    await expect(post([hang], 500)).rejects.toThrow(/Timeout 500ms exceeded/);
    expect(seen).toBe(3);
  });

  it("never repeats a request that was answered, whatever the answer", async () => {
    expect(await post([answer(200), answer(403)])).toBe(200);
    expect(seen).toBe(1);
    server!.close();
    seen = 0;
    expect(await post([answer(500), answer(403)])).toBe(500);
    expect(seen).toBe(1);
  });
});
