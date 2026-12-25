import type { Metadata } from "next";
import { Badge } from "@recx/design";
import { APTITUDE_AREA_LABEL } from "@recx/shared";
import { requirePageRole } from "@/lib/auth/guards";
import { topicOverview } from "@/server/queries/admin-aptitude";
import { AdminPageHeader, TBODY_ROW, TD, TH, THEAD_ROW, TableFrame } from "@/components/admin/admin-ui";
import { AptitudeTabs } from "@/components/admin/aptitude/aptitude-tabs";
import { TopicRuleSwitches } from "@/components/admin/aptitude/topic-rule-switches";
import { BulkTopicBar } from "@/components/admin/bulk/list-bars";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";

export const metadata: Metadata = { title: "Aptitude topics" };

/** `/admin/aptitude/topics` — what the bank holds for each topic, and how students may practise it (December 2026). */
export default async function AdminAptitudeTopicsPage() {
  await requirePageRole("ADMIN", "SUPER_ADMIN");
  const topics = await topicOverview();
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Topics and practice"
        description="Hide a topic from practice, or ask for restricted mode while students practise it: full screen, with copy, paste and the right-click menu turned off."
      />
      <AptitudeTabs active="topics" />
      <SelectionProvider rows={topics.map((t) => ({ id: t.topic, label: t.label }))}>
        <BulkTopicBar />
        <TableFrame label="Aptitude topics">
          <table className="w-full text-sm">
            <caption className="sr-only">Every aptitude topic, its published questions and its practice rules</caption>
            <thead>
              <tr className={THEAD_ROW}>
                <th className={TH}>
                  <SelectAllRows label="Select every topic" />
                </th>
                <th className={TH}>Topic</th>
                <th className={TH}>In practice</th>
                <th className={TH}>Quizzes only</th>
                <th className={TH}>Rules</th>
              </tr>
            </thead>
            <tbody>
              {topics.map((t) => (
                <tr key={t.topic} className={TBODY_ROW}>
                  <td className={TD}>
                    <SelectRow id={t.topic} />
                  </td>
                  <td className={TD}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{t.label}</span>
                      {t.hidden ? <Badge tone="default">Hidden</Badge> : null}
                      {t.restricted ? <Badge tone="warning">Restricted</Badge> : null}
                    </div>
                    <div className="text-xs text-muted">{APTITUDE_AREA_LABEL[t.area]}</div>
                  </td>
                  <td className={TD}>{t.practice === 0 ? <span className="text-warning">None</span> : t.practice}</td>
                  <td className={TD}>{t.quizOnly}</td>
                  <td className={TD}>
                    <TopicRuleSwitches topic={t.topic} label={t.label} hidden={t.hidden} restricted={t.restricted} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      </SelectionProvider>
      <p className="text-sm text-text-secondary">
        Full mocks draw from the questions in practice. Restricted mode is the page asking: it deters copying in a supervised room,
        and cannot stop a second device.
      </p>
    </div>
  );
}
