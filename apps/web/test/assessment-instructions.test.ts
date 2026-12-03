import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@/lib/markdown";

/**
 * An assessment's instructions are stored exactly as the author typed them
 * (createAssessment and duplicate validate only their length), and the form
 * calls them Markdown. The readiness page is where every candidate reads
 * them before a paper, so they must go through the shared sanitiser like
 * every other author text: raw, an author's <meta http-equiv="refresh">
 * redirected candidates off-site and a <style> restyled the page, neither of
 * which the CSP stops.
 */

const READINESS = path.resolve(__dirname, "../src/app/(exam)/assessments/[slug]/readiness/page.tsx");

describe("assessment instructions", () => {
  it("are rendered through renderMarkdown on the readiness page, never raw", () => {
    const source = readFileSync(READINESS, "utf8");
    expect(source).toContain("__html: renderMarkdown(assessment.instructions)");
    expect(source).not.toMatch(/__html:\s*assessment\.instructions/);
  });

  it("lose a meta refresh, a style block and a script on the way", () => {
    const html = renderMarkdown(
      [
        "Answer **every** question.",
        "",
        '<meta http-equiv="refresh" content="0;url=https://phish.example/rec-login">',
        "<style>body { display: none }</style>",
        "<script>alert(1)</script>",
      ].join("\n"),
    );
    expect(html).toContain("<strong>every</strong>");
    expect(html).not.toMatch(/<meta|<style|<script/i);
  });
});
