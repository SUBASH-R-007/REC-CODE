import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StandingSummary } from "@recx/shared";
import { StandingSummaryView } from "@/components/workspace/standing-summary";

/** What the results console says under an accepted practice verdict. */

(globalThis as { React?: typeof React }).React = React;

const render = (standing: StandingSummary) =>
  renderToStaticMarkup(React.createElement(StandingSummaryView, { standing, language: "Java 21" }));
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("StandingSummaryView", () => {
  it("quotes time and memory separately, against how many students", () => {
    const html = render({ ranked: true, peers: 42, time: { percent: 78, best: false }, space: { percent: 64, best: false } });
    expect(text(html)).toContain("Time Beats 78% of students");
    expect(text(html)).toContain("Memory Beats 64% of students");
    expect(text(html)).toContain("42 other students who solved this in Java 21");
    expect(text(html)).not.toContain("Nobody");
  });

  it("says so when nobody is faster, because a tie at the top reads as a middling percentage", () => {
    const html = render({ ranked: true, peers: 20, time: { percent: 50, best: true }, space: { percent: 10, best: false } });
    expect(text(html)).toContain("Nobody in this comparison is faster.");
    expect(text(html)).not.toContain("uses less");
  });

  it("shows no percentage below the floor, and says what it is waiting for", () => {
    const html = (peers: number) => text(render({ ranked: false, peers, needed: 20 }));
    expect(html(4)).toContain("once 20 other students have solved this in Java 21. So far, 4 have.");
    expect(html(1)).toContain("So far, 1 has.");
    expect(html(0)).toContain("So far, nobody else has.");
    expect(html(4)).not.toContain("%");
  });

  it("hides the bars from a screen reader, which is read the numbers", () => {
    const html = render({ ranked: true, peers: 42, time: { percent: 78, best: false }, space: { percent: 64, best: false } });
    expect(html.match(/<div aria-hidden="true"><div role="progressbar"/g)).toHaveLength(2);
  });
});
