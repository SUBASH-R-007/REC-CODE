import { standingResponse } from "@/app/api/submissions/_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where an accepted practice submission stands on time and memory (owner or ADMIN / SUPER_ADMIN). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return standingResponse(id);
}
