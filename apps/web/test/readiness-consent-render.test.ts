import { describe, expect, it } from "vitest";
import {
  CONSENT_CONTACT_UNSET,
  MONITORED_SIGNALS,
  PROCTORING_CONSENT_DECLINE,
  PROCTORING_CONSENT_LABEL,
  PROCTORING_CONSENT_POINTS,
} from "@recx/shared/consent";

/**
 * The consent section of the readiness check, folded (2026-12-04).
 *
 * The full list of what is recorded sits in a collapsed <details> so the page
 * is short, but it must still be ON the page before anything is agreed to:
 * the consent record hashes exactly these words, and a promise that is not
 * on the page is not one the candidate was shown. The checkbox, its label,
 * the "you do not have to agree" line and the contact stay outside the
 * fold, in view.
 */

const React = await import("react");
// apps/web/vitest.config.ts compiles .tsx with the classic JSX runtime.
(globalThis as { React?: unknown }).React = React;
const { createElement } = React;
const { renderToStaticMarkup } = await import("react-dom/server");
const { ReadinessCheck } = await import("@/components/exam/readiness-check");

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

const html = renderToStaticMarkup(
  createElement(ReadinessCheck, {
    slug: "probe",
    durationMinutes: 60,
    questionCount: 3,
    proctorNote: null,
    needsDevice: false,
    fullscreenHeld: false,
  }),
);
const open = html.indexOf("<details");
const close = html.indexOf("</details>");
const folded = html.slice(open, close);
const outside = html.slice(0, open) + html.slice(close);

describe("the readiness consent section", () => {
  it("folds the full list under a summary that names it", () => {
    expect(open).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(open);
    expect(html.indexOf("<details")).toBe(html.lastIndexOf("<details"));
    expect(folded).toMatch(/<summary[^>]*>What is recorded during this sitting<\/summary>/);
  });

  it("still has every recorded signal and every consent point on the page, inside the fold", () => {
    for (const signal of MONITORED_SIGNALS) expect(folded, signal).toContain(esc(signal));
    for (const point of PROCTORING_CONSENT_POINTS) expect(folded, point).toContain(esc(point));
  });

  it("keeps the checkbox, its label, the right to decline and the contact in view", () => {
    expect(outside).toContain('type="checkbox"');
    expect(outside).toContain(esc(PROCTORING_CONSENT_LABEL));
    expect(outside).toContain(esc(PROCTORING_CONSENT_DECLINE));
    expect(outside).toContain(esc(CONSENT_CONTACT_UNSET));
    expect(folded).not.toContain('type="checkbox"');
  });
});
