"use client";

import {
  bulkAddToCohort,
  bulkArchiveAnnouncements,
  bulkCloseContests,
  bulkEnrollInCourse,
  bulkEnrollInPlan,
  bulkPublishContests,
  bulkRemoveFromCohort,
  bulkRetireAptitudeQuestions,
  bulkSetAssessmentResults,
  bulkSetAssessmentStatus,
  bulkSetContestsArchived,
  bulkSetPlansPublished,
  bulkSignOutStudents,
  bulkSubmitAptitudeQuestions,
} from "@/server/actions/admin-bulk";
import { addQuestionsToAptitudeQuiz, setAptitudeQuestionsQuizOnly, setAptitudeTopicRules } from "@/server/actions/admin-aptitude-quizzes";
import { publishSelectedAptitudeQuestions } from "@/server/actions/super-aptitude";
import { BULK_MAX } from "@/lib/admin/bulk";
import { OperationPicker, type Operation } from "@/components/admin/bulk/operation-picker";

/** The bulk bars of the admin lists that need only a few operations each (December 2026). */

type Option = { readonly id: string; readonly title: string };
const options = (rows: readonly Option[]) => rows.map((r) => ({ value: r.id, label: r.title }));

export function BulkStudentsBar({
  cohorts,
  courses,
  sheets,
}: {
  cohorts: ReadonlyArray<{ id: string; name: string }>;
  courses: readonly Option[];
  sheets: readonly Option[];
}) {
  const cohort = {
    label: "Cohort",
    options: cohorts.map((c) => ({ value: c.id, label: c.name })),
    empty: "There is no named cohort yet.",
  };
  const operations: Operation[] = [
    {
      value: "course",
      label: "Enroll in a course",
      group: "Enroll",
      explain: "Students already in the course are left as they are.",
      done: "in the course",
      choice: { label: "Course", options: options(courses), empty: "There is no course yet." },
      chunk: BULK_MAX,
      run: (userIds, { choice }) => bulkEnrollInCourse({ userIds, courseId: choice }),
    },
    {
      value: "sheet",
      label: "Enroll on a sheet",
      group: "Enroll",
      explain: "Only sheets that staff enroll students on. Students already on it are left as they are.",
      done: "on the sheet",
      choice: { label: "Sheet", options: options(sheets), empty: "No sheet is set to “Staff enroll students”." },
      chunk: BULK_MAX,
      run: (userIds, { choice }) => bulkEnrollInPlan({ userIds, planId: choice }),
    },
    {
      value: "cohort-add",
      label: "Add to a cohort",
      group: "Cohorts",
      explain: "Adds them to a named cohort, for enrolling, filtering and reports.",
      done: "in the cohort",
      choice: cohort,
      run: (userIds, { choice }) => bulkAddToCohort({ userIds, cohortId: choice }),
    },
    {
      value: "cohort-remove",
      label: "Remove from a cohort",
      group: "Cohorts",
      explain: "Takes them out of a named cohort. Courses and sheets they were enrolled in stay.",
      done: "removed from the cohort",
      choice: cohort,
      run: (userIds, { choice }) => bulkRemoveFromCohort({ userIds, cohortId: choice }),
    },
    {
      value: "sign-out",
      label: "Sign out everywhere",
      group: "Account",
      explain: "Ends every session they have open. They can sign in again.",
      done: "signed out",
      text: { label: "Reason (recorded in the audit log)", min: 5, max: 500 },
      confirm: "Sign these students out now, even in the middle of work.",
      run: (userIds, { text }) => bulkSignOutStudents({ userIds, reason: text }),
    },
  ];
  return <OperationPicker noun="student" hint="Tick students to enroll or group them together." operations={operations} />;
}

export function BulkPlansBar({ noun }: { noun: string }) {
  const operations: Operation[] = [
    {
      value: "publish",
      label: "Publish",
      group: "State",
      explain: `Students see each ${noun}. An empty or seed-managed ${noun} stays as it was.`,
      done: "published",
      run: (planIds) => bulkSetPlansPublished({ planIds, published: true }),
    },
    {
      value: "unpublish",
      label: "Unpublish",
      group: "State",
      explain: "Students no longer see these. Their enrolments and progress are kept.",
      done: "unpublished",
      run: (planIds) => bulkSetPlansPublished({ planIds, published: false }),
    },
  ];
  return <OperationPicker noun={noun} hint={`Tick ${noun}s to publish or unpublish them together.`} operations={operations} />;
}

const ANNOUNCEMENT_OPERATIONS: readonly Operation[] = [
  {
    value: "archive",
    label: "Archive",
    group: "State",
    explain: "Takes the banner down and closes the announcement. Notifications already sent stay.",
    done: "archived",
    confirm: "Archive these announcements.",
    run: (ids) => bulkArchiveAnnouncements({ ids }),
  },
];

export function BulkAnnouncementsBar() {
  return <OperationPicker noun="announcement" hint="Tick announcements to archive them together." operations={ANNOUNCEMENT_OPERATIONS} />;
}

const ASSESSMENT_OPERATIONS: readonly Operation[] = [
  ...(
    [
      ["PUBLISHED", "Publish", "published", "Draft papers become visible to their candidates. A paper with no questions stays a draft."],
      ["OPEN", "Open", "opened", "Published or closed papers can be sat, within their own window."],
      ["CLOSED", "Close", "closed", "Open papers can no longer be started."],
      ["ARCHIVED", "Archive", "archived", "Published or closed papers leave the working list. Their marks are kept."],
    ] as const
  ).map(
    ([to, label, done, explain]): Operation => ({
      value: to,
      label,
      group: "State",
      explain,
      done,
      confirm: `${label} these assessments.`,
      run: (assessmentIds) => bulkSetAssessmentStatus({ assessmentIds, to }),
    }),
  ),
  {
    value: "release",
    label: "Release results",
    group: "Results",
    explain: "Candidates see their marks for these papers.",
    done: "with results released",
    confirm: "I have checked the marks of these papers.",
    run: (assessmentIds) => bulkSetAssessmentResults({ assessmentIds, published: true }),
  },
  {
    value: "withdraw",
    label: "Take results back",
    group: "Results",
    explain: "Candidates no longer see their marks, and are told the result is being checked.",
    done: "with results taken back",
    confirm: "Take back the results of these papers.",
    run: (assessmentIds) => bulkSetAssessmentResults({ assessmentIds, published: false }),
  },
];

export function BulkAssessmentsBar() {
  return (
    <OperationPicker noun="assessment" hint="Tick assessments to open, close or release them together." operations={ASSESSMENT_OPERATIONS} />
  );
}

const CONTEST_OPERATIONS: readonly Operation[] = [
  {
    value: "publish",
    label: "Publish",
    group: "State",
    explain: "Students can see and register for each draft contest. Its window, scoring and problems are then fixed.",
    done: "published",
    confirm: "Publish these contests. This cannot be undone.",
    run: (contestIds) => bulkPublishContests({ contestIds }),
  },
  {
    value: "close",
    label: "Close now",
    group: "State",
    explain:
      "A running contest ends at once: answers already sent count, and the standings stand. One that has not started is cancelled, and students no longer see it.",
    done: "closed",
    danger: true,
    confirm: "Close these contests now. This cannot be undone.",
    run: (contestIds) => bulkCloseContests({ contestIds }),
  },
  {
    value: "archive",
    label: "Archive",
    group: "State",
    explain: "Contests that are over leave this list and the students' list. Results are kept, and you can bring them back.",
    done: "archived",
    run: (contestIds) => bulkSetContestsArchived({ contestIds, archived: true }),
  },
];

const ARCHIVED_CONTEST_OPERATIONS: readonly Operation[] = [
  {
    value: "restore",
    label: "Bring back",
    group: "State",
    explain: "These return to the contest list, for you and for students.",
    done: "brought back",
    run: (contestIds) => bulkSetContestsArchived({ contestIds, archived: false }),
  },
];

export function BulkContestsBar({ archived }: { archived: boolean }) {
  return archived ? (
    <OperationPicker noun="contest" hint="Tick contests to bring them back together." operations={ARCHIVED_CONTEST_OPERATIONS} />
  ) : (
    <OperationPicker noun="contest" hint="Tick contests to publish, close or archive them together." operations={CONTEST_OPERATIONS} />
  );
}

/** Publishing is a super admin's; sending for review and retiring are any staff's. */
export function BulkAptitudeBar({
  canPublish,
  quizzes,
}: {
  canPublish: boolean;
  /** Quizzes whose questions can still change. */
  quizzes: ReadonlyArray<{ value: string; label: string }>;
}) {
  const operations: Operation[] = [
    ...(canPublish
      ? [
          {
            value: "publish",
            label: "Publish without review",
            group: "Publish and review",
            explain:
              "Publishes without a second reviewer. Every other check still applies, and a question that fails one stays where it was, with its reason. Once published, students can be scored on a question and its wording, options and answer can never change.",
            done: "published",
            confirm: "I have checked these questions, their answer keys and their worked explanations myself.",
            run: async (questionIds: string[]) => {
              const result = await publishSelectedAptitudeQuestions({ questionIds, confirm: true });
              return result.ok
                ? {
                    ok: true as const,
                    data: {
                      done: result.data.published,
                      failed: result.data.failed.map((f) => ({ id: f.questionId, message: f.message })),
                    },
                  }
                : result;
            },
          } satisfies Operation,
        ]
      : []),
    {
      value: "submit",
      label: "Send for review",
      group: "Publish and review",
      explain: "Puts each draft in the review queue.",
      done: "sent for review",
      run: (questionIds) => bulkSubmitAptitudeQuestions({ questionIds }),
    },
    {
      value: "add-to-quiz",
      label: "Add to a quiz",
      group: "Quizzes and practice",
      explain: "Adds each question to the end of the quiz. One already in it is skipped.",
      done: "added",
      choice: { label: "Quiz", options: quizzes, empty: "No quiz can take questions right now. Make one on the Quizzes tab first." },
      run: (questionIds, { choice }) => addQuestionsToAptitudeQuiz({ quizId: choice, questionIds }),
    },
    {
      value: "quiz-only",
      label: "Keep for quizzes only",
      group: "Quizzes and practice",
      explain: "Takes these out of topic practice and the full mocks, so students first meet them in a quiz.",
      done: "kept for quizzes",
      run: (questionIds) => setAptitudeQuestionsQuizOnly({ questionIds, quizOnly: true }),
    },
    {
      value: "practice-too",
      label: "Return to practice",
      group: "Quizzes and practice",
      explain: "Puts these back into topic practice and the full mocks.",
      done: "returned to practice",
      run: (questionIds) => setAptitudeQuestionsQuizOnly({ questionIds, quizOnly: false }),
    },
    {
      value: "retire",
      label: "Retire",
      group: "Remove",
      explain: "These are never served again. They are kept, because past answers and results refer to them.",
      done: "retired",
      danger: true,
      text: { label: "Reason (recorded, and a student may ask to see it)", min: 10, max: 500 },
      confirm: "Retire these questions. This cannot be undone.",
      run: (questionIds, { text }) => bulkRetireAptitudeQuestions({ questionIds, reason: text }),
    },
  ];
  return <OperationPicker noun="question" hint="Tick questions below to change them together." operations={operations} />;
}

/** Topics are named by their own key, so a ticked row is a topic. */
export function BulkTopicBar() {
  const rule = (topics: string[], set: { hidden?: boolean; restricted?: boolean }) => setAptitudeTopicRules({ topics: topics as never, ...set });
  const operations: Operation[] = [
    {
      value: "restrict",
      label: "Turn restricted mode on",
      group: "Restricted mode",
      explain: "Practising these topics asks for full screen, with copy, paste and the right-click menu turned off.",
      done: "restricted",
      run: (topics) => rule(topics, { restricted: true }),
    },
    {
      value: "unrestrict",
      label: "Turn restricted mode off",
      group: "Restricted mode",
      explain: "Practising these topics works in an ordinary window again.",
      done: "no longer restricted",
      run: (topics) => rule(topics, { restricted: false }),
    },
    {
      value: "hide",
      label: "Hide from practice",
      group: "Practice",
      explain: "Students no longer see these topics in practice. Quizzes and full mocks can still use their questions.",
      done: "hidden",
      run: (topics) => rule(topics, { hidden: true }),
    },
    {
      value: "show",
      label: "Show in practice",
      group: "Practice",
      explain: "Students can practise these topics again.",
      done: "shown",
      run: (topics) => rule(topics, { hidden: false }),
    },
  ];
  return <OperationPicker noun="topic" hint="Tick topics below to change them together." operations={operations} />;
}
