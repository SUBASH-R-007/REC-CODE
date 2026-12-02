import { describe, expect, it, vi } from "vitest";

/**
 * "Publish without validation" and "Approve without validation" are
 * explicit: each sits behind its own checkbox, is offered only when
 * validation is what is left blocking, and the default button is the
 * validating one. (The server enforces the rest; see
 * problem-publish-without-validation.db.test.ts.)
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@recx/design", async (orig) => ({ ...(await orig<typeof import("@recx/design")>()), useToast: () => ({ toast: () => undefined }) }));
vi.mock("@/server/actions/admin-problems", () => ({
  approveVersion: vi.fn(),
  publishProblemVersion: vi.fn(),
  refreshValidation: vi.fn(),
  returnToDraft: vi.fn(),
  revokeVersionApproval: vi.fn(),
  startProblemValidation: vi.fn(),
  submitForReview: vi.fn(),
  withdrawFromReview: vi.fn(),
}));

const React = await import("react");
// apps/web/vitest.config.ts compiles .tsx with the classic JSX runtime.
(globalThis as { React?: unknown }).React = React;
const { createElement } = React;
const { renderToStaticMarkup } = await import("react-dom/server");
const { ValidationControls } = await import("@/components/admin/problems/validation-controls");
const { ReviewPanel } = await import("@/components/admin/problems/review-panel");

const controls = (publishable: boolean, canSkipValidation?: boolean) =>
  renderToStaticMarkup(
    createElement(ValidationControls, { versionId: "v1", canValidate: true, publishable, canSkipValidation, expectedProblemVersion: 3 }),
  );
const review = (validationComplete: boolean | undefined, selfReview = false, stage: "IN_REVIEW" | "APPROVED" = "IN_REVIEW") =>
  renderToStaticMarkup(createElement(ReviewPanel, { versionId: "v1", stage, editSeq: 0, selfReview, validationComplete }));

/** The Publish button's markup (the last button of the row). */
const publishButton = (html: string) => /<button[^>]*>(?:(?!<button).)*Publish(?:(?!<button).)*<\/button>/.exec(html)?.[0] ?? "";

describe("publish without validation (validation page)", () => {
  it("is not offered by default, and the Publish button follows publishable", () => {
    const blocked = controls(false);
    expect(blocked).not.toMatch(/without validation/);
    expect(publishButton(blocked)).toMatch(/disabled=""/);
    const ready = controls(true);
    expect(ready).not.toMatch(/without validation/);
    expect(publishButton(ready)).not.toMatch(/disabled=""/);
  });

  it("is a separate, unticked checkbox when only validation blocks; the button stays the validating one until it is ticked", () => {
    const html = controls(false, true);
    expect(html).toMatch(/type="checkbox"/);
    expect(html).not.toMatch(/checked=""/);
    expect(html).toMatch(/Publish without validation\. Time limits fall back/);
    const button = publishButton(html);
    expect(button).toMatch(/disabled=""/);
    expect(button).not.toMatch(/Publish without validation/);
  });

  it("is not offered when validation is complete", () => {
    expect(controls(true, true)).not.toMatch(/type="checkbox"/);
  });
});

describe("approve without validation (problem page)", () => {
  it("is offered to a reviewer while validation is incomplete, unticked, beside the plain Approve button", () => {
    const html = review(false);
    expect(html).toMatch(/Approve without validation \(validation is not complete\)/);
    expect(html).not.toMatch(/checked=""/);
    expect(html).toMatch(/>Approve<\/button>/);
  });

  it("is not offered when validation is complete, to the revision's own author, or once approved", () => {
    expect(review(true)).not.toMatch(/without validation/);
    expect(review(undefined)).not.toMatch(/without validation/);
    expect(review(false, true)).not.toMatch(/without validation/);
    expect(review(false, false, "APPROVED")).not.toMatch(/without validation/);
  });
});

describe('"Publish now" (a new problem\'s draft)', () => {
  const draft = (publishNow?: { expectedProblemVersion: number; blocked: boolean }, validationComplete = false) =>
    renderToStaticMarkup(createElement(ReviewPanel, { versionId: "v1", stage: "DRAFT", editSeq: 0, selfReview: true, validationComplete, publishNow }));
  const publishNowButton = (html: string) => /<button[^>]*>Publish now<\/button>/.exec(html)?.[0] ?? "";

  it("is offered beside Submit for review, disabled until the originality attestation is ticked", () => {
    const html = draft({ expectedProblemVersion: 0, blocked: false });
    expect(html).toMatch(/Submit for review/);
    expect(publishNowButton(html)).toMatch(/disabled=""/);
    expect(html).not.toMatch(/checked=""/);
    expect(html).toMatch(/skips the second admin&#x27;s review and validation/);
    expect(draft({ expectedProblemVersion: 0, blocked: false }, true)).toMatch(/skips the second admin&#x27;s review\.</);
  });

  it("is not offered for a live problem's revision, and says why it is blocked by content errors", () => {
    expect(draft()).not.toMatch(/Publish now/);
    const blocked = draft({ expectedProblemVersion: 0, blocked: true });
    expect(publishNowButton(blocked)).toMatch(/disabled=""/);
    expect(blocked).toMatch(/Fix the errors above to publish/);
  });
});
