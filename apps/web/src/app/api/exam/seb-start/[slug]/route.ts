import { sebStart } from "@/lib/exam/seb-launch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Where Safe Exam Browser starts for a paper: the start URL in the settings
 * file. It takes the one-time code from "Open in Safe Exam Browser", signs the
 * window in and goes on to the page (lib/exam/seb-launch.ts).
 */
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  return sebStart(request, "assessment", (await context.params).slug);
}
