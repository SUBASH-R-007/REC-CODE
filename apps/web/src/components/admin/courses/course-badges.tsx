import type { CourseStatus } from "@recx/db";
import { Badge } from "@recx/design";
import type { CourseGradeState } from "@recx/shared/courses";

const STATUS: Record<CourseStatus, { label: string; tone: "success" | "default" | "warning" }> = {
  DRAFT: { label: "Draft", tone: "default" },
  PUBLISHED: { label: "Published", tone: "success" },
  ARCHIVED: { label: "Archived", tone: "warning" },
};

export function CourseStatusBadge({ status }: { status: CourseStatus }) {
  const s = STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

const GRADES: Record<CourseGradeState, { label: string; tone: "success" | "default" | "warning" }> = {
  OFF: { label: "No grades", tone: "default" },
  HIDDEN: { label: "Grades hidden", tone: "warning" },
  SHOWN: { label: "Grades published", tone: "success" },
};

export function CourseGradesBadge({ grades }: { grades: CourseGradeState }) {
  const g = GRADES[grades];
  return <Badge tone={g.tone}>{g.label}</Badge>;
}

/** "3.4 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
