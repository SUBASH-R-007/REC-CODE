"use client";

import { TOPICS, TOPIC_LABEL, type Topic } from "@recx/shared";
import {
  bulkAddProblemsToCourse,
  bulkAddProblemsToPlan,
  bulkApproveProblems,
  bulkChangeProblemTopic,
  bulkPublishProblems,
  bulkReturnProblems,
  bulkSetProblemLockdown,
  bulkSetProblemVisibility,
  bulkSubmitProblems,
  bulkValidateProblems,
} from "@/server/actions/admin-problems-bulk";
import { bulkRetireProblems } from "@/server/actions/super-problems";
import { OperationPicker, type Operation } from "@/components/admin/bulk/operation-picker";

/** What the bar offers to add ticked problems to. Loaded by the page. */
export interface BulkProblemTargets {
  readonly courseTopics: ReadonlyArray<{ courseTitle: string; topicId: string; topicTitle: string }>;
  readonly planSections: ReadonlyArray<{ kind: "SHEET" | "TRACK"; planId: string; planTitle: string; sectionId: string; sectionTitle: string }>;
}

const TOPIC_OPTIONS = TOPICS.map((topic) => ({ value: topic, label: TOPIC_LABEL[topic] }));

const SKIP_VALIDATION = {
  name: "withoutValidation",
  label: "Also skip validation (the model solutions have not been checked against the tests).",
};

function operations(targets: BulkProblemTargets, canRetire: boolean): Operation[] {
  const lockdown = (value: "NONE" | "RESTRICTED" | "SEB" | "RECX", label: string, explain: string): Operation => ({
    value: `lockdown-${value}`,
    label,
    group: "How students open it",
    explain,
    done: `set to ${label.toLowerCase().startsWith("normal") ? "open in any browser" : label}`,
    run: (problemIds) => bulkSetProblemLockdown({ problemIds, lockdown: value }),
  });
  const visibility = (value: "PUBLIC" | "HIDDEN" | "COURSE", label: string, done: string, explain: string): Operation => ({
    value: `visibility-${value}`,
    label,
    group: "Who can see it",
    explain,
    done,
    run: (problemIds) => bulkSetProblemVisibility({ problemIds, visibility: value }),
  });
  return [
    {
      value: "publish-without-review",
      label: "Publish without review",
      group: "Publish and review",
      explain:
        "Publishes the open revision of each problem without a second admin. Only for problems never published before: a new revision of a live problem still needs approval. A problem that fails a check stays as it was, with its reason.",
      done: "published",
      flags: [SKIP_VALIDATION],
      confirm: "I have checked these problems myself, and their content is originally authored.",
      run: (problemIds, { flags }) =>
        bulkPublishProblems({ problemIds, withoutReview: true, withoutValidation: flags.has("withoutValidation"), confirm: true }),
    },
    {
      value: "publish-approved",
      label: "Publish approved revisions",
      group: "Publish and review",
      explain: "Publishes the open revision of each problem that a second admin has approved. The others are left as they are.",
      done: "published",
      flags: [SKIP_VALIDATION],
      confirm: "Publish these to students.",
      run: (problemIds, { flags }) =>
        bulkPublishProblems({ problemIds, withoutReview: false, withoutValidation: flags.has("withoutValidation"), confirm: true }),
    },
    {
      value: "validate",
      label: "Start validation",
      group: "Publish and review",
      explain: "Runs each open revision's model solutions against its tests. The results appear on each problem's page.",
      done: "sent for validation",
      run: (problemIds) => bulkValidateProblems({ problemIds }),
    },
    {
      value: "submit",
      label: "Send for review",
      group: "Publish and review",
      explain: "Puts each draft in the review queue for another admin.",
      done: "sent for review",
      confirm: "The content of these problems is originally authored.",
      run: (problemIds) => bulkSubmitProblems({ problemIds, attestOriginal: true }),
    },
    {
      value: "approve",
      label: "Approve",
      group: "Publish and review",
      explain: "Approves each revision waiting for review. You cannot approve one you wrote, edited or submitted.",
      done: "approved",
      flags: [SKIP_VALIDATION],
      confirm: "I have reviewed these problems.",
      run: (problemIds, { flags }) => bulkApproveProblems({ problemIds, withoutValidation: flags.has("withoutValidation") }),
    },
    {
      value: "return",
      label: "Return to draft",
      group: "Publish and review",
      explain: "Sends each revision under review back to its author with your comment.",
      done: "returned to draft",
      text: { label: "What to change", min: 5, max: 1000 },
      run: (problemIds, { text }) => bulkReturnProblems({ problemIds, comment: text }),
    },
    visibility("PUBLIC", "Show to students", "shown to students", "Every student can find and open these once they are published."),
    visibility(
      "HIDDEN",
      "Hide from students",
      "hidden from students",
      "No student can find or open these, even published ones. A student in a running contest that uses one keeps it until the contest ends.",
    ),
    visibility("COURSE", "Course only", "set to course only", "Only students enrolled in a course that has the problem can open it."),
    lockdown("NONE", "Normal (any browser)", "Students open and solve these in any browser. Applies at once."),
    lockdown("RESTRICTED", "Restricted mode", "Full screen, with copy, paste and right-click blocked by the page. Applies at once."),
    lockdown("SEB", "Safe Exam Browser", "These open only in Safe Exam Browser, checked by the server. Applies at once, to students working on them now too."),
    lockdown("RECX", "REC Exam Browser", "These open only in REC Exam Browser 1.1.0 or later, checked by the server. Applies at once, to students working on them now too."),
    {
      value: "topic-add",
      label: "Add a topic tag",
      group: "Organise",
      explain: "Adds the tag to each problem. A problem holds at most four.",
      done: "tagged",
      choice: { label: "Topic", options: TOPIC_OPTIONS, empty: "" },
      run: (problemIds, { choice }) => bulkChangeProblemTopic({ problemIds, topic: choice as Topic, change: "add" }),
    },
    {
      value: "topic-remove",
      label: "Remove a topic tag",
      group: "Organise",
      explain: "Takes the tag off each problem that has it. A problem keeps at least one.",
      done: "without the tag",
      choice: { label: "Topic", options: TOPIC_OPTIONS, empty: "" },
      run: (problemIds, { choice }) => bulkChangeProblemTopic({ problemIds, topic: choice as Topic, change: "remove" }),
    },
    {
      value: "course",
      label: "Add to a course",
      group: "Organise",
      explain: "Adds each published problem to the end of the topic, as a required item. Edit it in the course afterwards.",
      done: "added to the course",
      choice: {
        label: "Course topic",
        options: targets.courseTopics.map((t) => ({ value: t.topicId, label: t.topicTitle, group: t.courseTitle })),
        empty: "No course has a topic yet.",
      },
      run: (problemIds, { choice }) => bulkAddProblemsToCourse({ problemIds, topicId: choice }),
    },
    {
      value: "plan",
      label: "Add to a sheet or track",
      group: "Organise",
      explain: "Adds each published problem to the end of the section.",
      done: "added",
      choice: {
        label: "Section",
        options: targets.planSections.map((s) => ({
          value: `${s.planId}:${s.sectionId}`,
          label: s.sectionTitle,
          group: `${s.kind === "SHEET" ? "Sheet" : "Track"}: ${s.planTitle}`,
        })),
        empty: "No sheet or track that you can edit has a section yet.",
      },
      run: (problemIds, { choice }) => {
        const [planId = "", sectionId = ""] = choice.split(":");
        return bulkAddProblemsToPlan({ problemIds, planId, sectionId });
      },
    },
    ...(canRetire
      ? [
          {
            value: "retire",
            label: "Retire",
            group: "Remove",
            explain:
              "Takes each published problem out of the catalogue for good. Old submissions are kept. To take one away for a while, hide it instead.",
            done: "retired",
            danger: true,
            text: { label: "Reason (recorded in the audit log)", min: 10, max: 500 },
            confirm: "Retire these problems. This cannot be undone here.",
            run: (problemIds: string[], { text }: { text: string }) => bulkRetireProblems({ problemIds, reason: text }),
          } satisfies Operation,
        ]
      : []),
  ];
}

export function BulkProblemsBar({ targets, canRetire }: { targets: BulkProblemTargets; canRetire: boolean }) {
  return (
    <OperationPicker
      noun="problem"
      hint="Tick problems below to publish, hide, lock or organise them together."
      operations={operations(targets, canRetire)}
    />
  );
}
