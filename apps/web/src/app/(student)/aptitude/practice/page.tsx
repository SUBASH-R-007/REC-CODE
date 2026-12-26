import type { Metadata } from "next";
import Link from "@/components/link";
import { APTITUDE_AREAS, APTITUDE_AREA_LABEL } from "@recx/shared";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { PracticeView, practiceSetFrom } from "@/components/aptitude/practice-view";

export const metadata: Metadata = { title: "Mixed aptitude practice" };

/** `/aptitude/practice` — practice across topics: a whole area, or everything (December 2026). */
export default async function MixedPracticePage({
  searchParams,
}: {
  searchParams: Promise<{ area?: string | string[]; set?: string | string[] }>;
}) {
  const user = await requireStudentSectionPage("aptitude");
  const params = await searchParams;
  const area = APTITUDE_AREAS.find((a) => a === (Array.isArray(params.area) ? params.area[0] : params.area));

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <Link href="/aptitude" className="text-sm text-text-secondary hover:underline">
          ← Aptitude
        </Link>
        <h1 className="font-display text-2xl font-bold tracking-tight">Mixed practice</h1>
        <p className="text-sm text-text-secondary">
          {area ? `Questions from every ${APTITUDE_AREA_LABEL[area]} topic.` : "Questions from every topic, the way a real paper mixes them."}
        </p>
      </header>
      <PracticeView userId={user.id} {...(area ? { area } : {})} set={practiceSetFrom(params.set)} />
    </div>
  );
}
