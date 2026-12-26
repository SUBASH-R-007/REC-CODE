import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { rankSolution, summarizeStanding, type StandingSummary } from "@recx/shared";
import { StandingSummaryView } from "@/components/workspace/standing-summary";

/** What the results console shows under an accepted practice verdict. */

(globalThis as { React?: typeof React }).React = React;

const render = (standing: StandingSummary) =>
  renderToStaticMarkup(React.createElement(StandingSummaryView, { standing, language: "Java 21" }));
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const ranked = (mine: { ms: number; kb: number }) =>
  summarizeStanding(
    rankSolution({
      mine: { ...mine, growth: null },
      peers: Array.from({ length: 42 }, (_, k) => ({ ms: 100 + k * 10, kb: 2048 + k * 200, growth: null })),
    }),
  );

describe("StandingSummaryView", () => {
  it("has a card each for time and memory, with the reading and the share beaten", () => {
    const standing = ranked({ ms: 245, kb: 4096 });
    if (!standing.ranked) throw new Error("expected a ranking");
    const html = render(standing);
    expect(text(html)).toContain(`Time 245 ms Beats ${standing.time.percent}%`);
    expect(text(html)).toContain(`Memory 4.0 MB Beats ${standing.space.percent}%`);
    expect(text(html)).toContain("42 other students who solved this in Java 21");
    // Time is selected first; the state is announced, not only coloured.
    expect([...html.matchAll(/aria-pressed="(true|false)"/g)].map((m) => m[1])).toEqual(["true", "false"]);
  });

  it("draws one column per band and marks the student's own in words", () => {
    const standing = ranked({ ms: 245, kb: 4096 });
    if (!standing.ranked) throw new Error("expected a ranking");
    const html = render(standing);
    expect(html.match(/data-band=/g)).toHaveLength(standing.time.bands.length);
    expect(html.match(/>You</g)).toHaveLength(1);
    expect(text(html)).toMatch(/\d+ ms – \d+ ms : \d+ students \(\d+%\)/);
  });

  it("gives a screen reader the same numbers as a table, and hides the plot", () => {
    const html = render(ranked({ ms: 245, kb: 4096 }));
    const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
    expect(table).toContain("<caption>");
    expect(table).not.toContain("data-band");
    const counts = [...table.matchAll(/<td>(\d+)/g)].map((m) => Number(m[1]));
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(43);
    expect(table.match(/\(yours\)/g)).toHaveLength(1);
  });

  it("says so when nobody is faster, because a tie at the top reads as a middling percentage", () => {
    expect(text(render(ranked({ ms: 100, kb: 9999 })))).toContain("Nobody in this comparison is faster.");
    expect(text(render(ranked({ ms: 110, kb: 1 })))).not.toContain("Nobody in this comparison is faster.");
  });

  it("draws a single column when every reading is the same", () => {
    const same = summarizeStanding(
      rankSolution({
        mine: { ms: 50, kb: 2048, growth: null },
        peers: Array.from({ length: 20 }, () => ({ ms: 50, kb: 2048, growth: null })),
      }),
    );
    const html = render(same);
    expect(html.match(/data-band=/g)).toHaveLength(1);
    expect(text(html)).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("shows no percentage below the floor, and says what it is waiting for", () => {
    const html = (peers: number) => text(render({ ranked: false, peers, needed: 20 }));
    expect(html(4)).toContain("once 20 other students have solved this in Java 21. So far, 4 have.");
    expect(html(1)).toContain("So far, 1 has.");
    expect(html(0)).toContain("So far, nobody else has.");
    expect(html(4)).not.toContain("%");
  });
});
