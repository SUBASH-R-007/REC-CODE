import "server-only";
import { decideMaterialPing, materialDone, mergePagesSeen, MATERIAL_POLICY } from "@recx/shared/courses";
import { z } from "zod";
import { db } from "@/lib/db";
import { materialAccess, type Viewer } from "@/lib/courses/student";

/**
 * Learning-material progress (December 2026): one heartbeat from the viewer
 * or the player, checked and credited by the server.
 *
 * The viewer sends a ping every MATERIAL_POLICY.pingIntervalMs while it is
 * in front and focused (a document) or playing (a video), carrying the
 * seconds it counted and, for a document, the pages it showed. The server
 * credits no more than the student claims, than the clock moved since the
 * last accepted ping, or than the per-ping cap -- the first ping only starts
 * the clock -- so leaving a tab open in the background, or a script
 * claiming an hour, earns nothing extra. Done is decided here
 * (materialDone): every page seen and the minimum time for a document, 90%
 * of its length for a video. Once done it stays done.
 *
 * Nothing is recorded for staff previewing a course, for a material that is
 * not ready, or for an item a sequential course still keeps locked.
 */

export const materialPingSchema = z
  .object({
    itemId: z.string().min(1).max(64),
    seconds: z.number().int().min(0).max(3_600),
    pages: z.array(z.number().int().min(1).max(10_000)).max(1_000).default([]),
  })
  .strict();

export type MaterialPingOutcome =
  | {
      readonly status: "accepted";
      readonly credited: number;
      readonly activeSeconds: number;
      readonly pagesSeen: number;
      readonly done: boolean;
    }
  | { readonly status: "preview" }
  | { readonly status: "rate-limited"; readonly retryAfterMs: number }
  | { readonly status: "locked" }
  | { readonly status: "not-found" };

export async function recordMaterialPing(
  viewer: Viewer,
  input: z.infer<typeof materialPingSchema>,
  now: Date = new Date(),
): Promise<MaterialPingOutcome> {
  const access = await materialAccess(viewer, input.itemId, now);
  if (!access.ok) return { status: access.reason };
  if (access.preview) return { status: "preview" };
  if (access.material.state !== "READY") return { status: "not-found" };
  const item = { id: access.itemId, courseId: access.courseId };

  const material = access.material;
  const pageCount = material.pageCount ?? 0;
  const reported = material.kind === "DOCUMENT" ? input.pages : [];
  const key = { userId_itemId: { userId: viewer.id, itemId: item.id } };
  const row = await db.courseItemProgress.findUnique({
    where: key,
    select: { activeSeconds: true, pagesSeen: true, lastPingAt: true, completedAt: true },
  });

  const decision = decideMaterialPing({ claimedSeconds: input.seconds, lastPingAt: row?.lastPingAt ?? null, now });
  if (!decision.ok) return { status: "rate-limited", retryAfterMs: decision.retryAfterMs };

  const pagesSeen = mergePagesSeen(row?.pagesSeen ?? [], reported, pageCount);
  const activeSeconds = (row?.activeSeconds ?? 0) + decision.credit;
  const done =
    row?.completedAt != null ||
    materialDone({
      kind: material.kind,
      pageCount: material.pageCount,
      durationSeconds: material.durationSeconds,
      minSeconds: material.minSeconds,
      pagesSeen,
      activeSeconds,
    });
  const completedAt = row?.completedAt ?? (done ? now : null);

  if (!row) {
    const created = await db.courseItemProgress.createMany({
      data: [{ userId: viewer.id, itemId: item.id, courseId: item.courseId, activeSeconds, pagesSeen, lastPingAt: now, completedAt }],
      skipDuplicates: true,
    });
    // count 0: a concurrent first ping won the insert.
    if (created.count === 0) return { status: "rate-limited", retryAfterMs: MATERIAL_POLICY.minPingGapMs };
  } else {
    // Compare-and-set on the last ping, so two pings racing credit once.
    const updated = await db.courseItemProgress.updateMany({
      where: { userId: viewer.id, itemId: item.id, lastPingAt: row.lastPingAt },
      data: { activeSeconds, pagesSeen, lastPingAt: now, completedAt },
    });
    if (updated.count === 0) return { status: "rate-limited", retryAfterMs: MATERIAL_POLICY.minPingGapMs };
  }
  return { status: "accepted", credited: decision.credit, activeSeconds, pagesSeen: pagesSeen.length, done };
}

/** The student's own progress on one material, for the viewer's first paint. */
export async function ownMaterialProgress(
  userId: string,
  itemId: string,
): Promise<{ activeSeconds: number; pagesSeen: number[]; done: boolean }> {
  const row = await db.courseItemProgress.findUnique({
    where: { userId_itemId: { userId, itemId } },
    select: { activeSeconds: true, pagesSeen: true, completedAt: true },
  });
  return { activeSeconds: row?.activeSeconds ?? 0, pagesSeen: row?.pagesSeen ?? [], done: row?.completedAt != null };
}
