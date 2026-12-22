"use client";

import { bulkChangeCourseItems, bulkMarkCourseItemDone, bulkSetCourseStatus, bulkUnenrollFromCourse } from "@/server/actions/admin-course-tools";
import { OperationPicker, type Operation } from "@/components/admin/bulk/operation-picker";

/** The bulk bars of the course pages: the list of courses, one course's items, and its gradebook (December 2026). */

const COURSE_OPERATIONS: readonly Operation[] = [
  {
    value: "publish",
    label: "Publish",
    group: "State",
    explain: "Enrolled students see each course. A course with nothing shown in it stays as it was.",
    done: "published",
    run: (courseIds) => bulkSetCourseStatus({ courseIds, status: "PUBLISHED" }),
  },
  {
    value: "draft",
    label: "Take back to draft",
    group: "State",
    explain: "Students no longer see these courses. Enrolments and progress are kept.",
    done: "taken back to draft",
    run: (courseIds) => bulkSetCourseStatus({ courseIds, status: "DRAFT" }),
  },
  {
    value: "archive",
    label: "Archive",
    group: "State",
    explain: "Students no longer see these courses. Progress and grades are kept, and a course can be published again.",
    done: "archived",
    run: (courseIds) => bulkSetCourseStatus({ courseIds, status: "ARCHIVED" }),
  },
];

export function BulkCoursesBar() {
  return <OperationPicker noun="course" hint="Tick courses to publish or archive them together." operations={COURSE_OPERATIONS} />;
}

export function BulkCourseItemsBar({ topics }: { topics: ReadonlyArray<{ id: string; title: string }> }) {
  const operations: Operation[] = [
    {
      value: "hide",
      label: "Hide from students",
      group: "Who sees it",
      explain: "Students no longer see these items, and they are neither required nor graded while hidden. Progress on them is kept.",
      done: "hidden",
      run: (itemIds) => bulkChangeCourseItems({ itemIds, change: "hide" }),
    },
    {
      value: "show",
      label: "Show to students",
      group: "Who sees it",
      explain: "Students see these items once their topic is shown and open.",
      done: "shown",
      run: (itemIds) => bulkChangeCourseItems({ itemIds, change: "show" }),
    },
    {
      value: "required",
      label: "Make required",
      group: "Completion",
      explain: "These count toward completing the course.",
      done: "made required",
      run: (itemIds) => bulkChangeCourseItems({ itemIds, change: "required" }),
    },
    {
      value: "optional",
      label: "Make optional",
      group: "Completion",
      explain: "These no longer count toward completing the course.",
      done: "made optional",
      run: (itemIds) => bulkChangeCourseItems({ itemIds, change: "optional" }),
    },
    {
      value: "move",
      label: "Move to another topic",
      group: "Organise",
      explain: "Puts them at the end of the topic, in this order. Students' progress moves with them.",
      done: "moved",
      choice: { label: "Topic", options: topics.map((t) => ({ value: t.id, label: t.title })), empty: "" },
      run: (itemIds, { choice }) => bulkChangeCourseItems({ itemIds, change: "move", topicId: choice }),
    },
    {
      value: "delete",
      label: "Remove from the course",
      group: "Organise",
      explain: "Deletes the items with their files, quiz questions, attempts and progress. The coding problems themselves are not touched.",
      done: "removed",
      danger: true,
      confirm: "Remove these items and every student's progress on them. This cannot be undone.",
      run: (itemIds) => bulkChangeCourseItems({ itemIds, change: "delete" }),
    },
  ];
  return <OperationPicker noun="item" hint="Tick items in any topic to change them together." operations={operations} />;
}

export function BulkGradebookBar({
  courseId,
  items,
}: {
  courseId: string;
  items: ReadonlyArray<{ id: string; title: string; topic: string }>;
}) {
  const choice = {
    label: "Item",
    options: items.map((i) => ({ value: i.id, label: i.title, group: i.topic })),
    empty: "This course has no items yet.",
  };
  const operations: Operation[] = [
    {
      value: "mark",
      label: "Mark an item done",
      group: "Progress",
      explain: "For work done outside the site, or an excused item. It counts toward completion, not toward the score.",
      done: "marked done",
      choice,
      run: (userIds, input) => bulkMarkCourseItemDone({ itemId: input.choice, userIds, done: true }),
    },
    {
      value: "unmark",
      label: "Take back a staff mark",
      group: "Progress",
      explain: "Removes a mark staff gave. What a student finished themselves stays finished.",
      done: "updated",
      choice,
      run: (userIds, input) => bulkMarkCourseItemDone({ itemId: input.choice, userIds, done: false }),
    },
    {
      value: "unenroll",
      label: "Take out of the course",
      group: "Enrolment",
      explain: "They no longer see the course. Their progress is kept and comes back if they are enrolled again.",
      done: "taken out of the course",
      danger: true,
      confirm: "Take these students out of the course.",
      run: (userIds) => bulkUnenrollFromCourse({ courseId, userIds }),
    },
  ];
  return <OperationPicker noun="student" hint="Tick students to mark work done or take them out together." operations={operations} />;
}
