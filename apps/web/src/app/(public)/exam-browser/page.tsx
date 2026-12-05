import type { Metadata } from "next";
import { headers } from "next/headers";
import { Card } from "@recx/design";
import { examBrowserDownloads, likelyPlatform } from "@/lib/exam/exam-browser-downloads";

export const metadata: Metadata = {
  title: "REC Exam Browser",
  description: "Download REC Exam Browser.",
};

// Never prerendered: it reads the deployment's version floor.
export const dynamic = "force-dynamic";

/**
 * `/exam-browser` — the download, and nothing else (Phase 14e, trimmed
 * 2026-12-04). Public: a candidate can fetch it without signing in. What the
 * browser does and cannot do is documented in `docs/EXAM-BROWSER.md` §4, and
 * the readiness page says whether a paper needs it and whether a copy is too
 * old to sit with.
 */
/** Bytes a person can read, for a file they are about to wait for. */
function megabytes(bytes: number | null): string | null {
  return bytes === null ? null : `${(bytes / 1_000_000).toFixed(0)} MB`;
}

export default async function ExamBrowserPage() {
  const [downloads, userAgent] = await Promise.all([
    examBrowserDownloads(),
    headers().then((all) => all.get("user-agent")),
  ]);
  // A guess at which button to put first, never a gate: every build stays
  // listed, because a candidate downloading on one machine for another is
  // ordinary the evening before a paper.
  const mine = likelyPlatform(userAgent);
  const offers = downloads.available
    ? [...downloads.offers].sort((a, b) => Number(b.platform === mine) - Number(a.platform === mine))
    : [];

  return (
    <div className="mx-auto max-w-xl px-6 py-10">
      <h1 className="font-display text-3xl font-semibold text-text">REC Exam Browser</h1>

      <Card className="mt-6 p-5">
        {downloads.available ? (
          <>
            <ul className="space-y-2">
              {offers.map((offer) => (
                <li key={offer.platform}>
                  <a
                    href={`/api/exam-browser/download/${offer.platform}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl border border-border px-4 py-3 text-sm hover:border-accent"
                    download
                  >
                    <span className="font-medium text-text">
                      Download for {offer.label}
                      {offer.platform === mine ? (
                        <span className="ml-2 text-xs text-text-secondary">(this machine)</span>
                      ) : null}
                    </span>
                    <span className="text-xs text-text-secondary tabular-nums">
                      {[`Version ${downloads.version}`, megabytes(offer.bytes), offer.signed ? null : "unsigned"]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            {offers.some((offer) => offer.sha256) ? (
              <details className="mt-3">
                <summary className="cursor-pointer text-xs text-text-secondary">Checksums</summary>
                <dl className="mt-2 space-y-1 text-xs">
                  {offers
                    .filter((offer) => offer.sha256)
                    .map((offer) => (
                      <div key={offer.platform}>
                        <dt className="text-text-secondary">{offer.file}</dt>
                        <dd className="break-all font-mono text-text">{offer.sha256}</dd>
                      </div>
                    ))}
                </dl>
              </details>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-text-secondary">
            {downloads.reason === "switched_off"
              ? "Downloads are switched off. Ask your department or invigilator for the installer."
              : "No download is available yet. Ask your department or invigilator for the installer."}
          </p>
        )}
      </Card>
    </div>
  );
}
