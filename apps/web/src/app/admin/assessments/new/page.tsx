import type { Metadata } from "next";
import { ButtonLink, Card } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { listNamedCohortOptions } from "@/server/queries/admin-cohorts";
import { CreateAssessmentForm } from "@/components/admin/assessments/assessment-forms";

export const metadata: Metadata = { title: "New assessment" };

/**
 * Create an assessment (Phase 12a). It arrives as a DRAFT with nothing to
 * sit: questions and halls are added on its own page, and publishing is what
 * freezes the terms.
 */
export default async function NewAssessmentPage() {
  // The scoped guard: this page now reads from a module that reads students
  // (the named cohorts' list), and tests/repo/admin-scope.test.ts R8 asks
  // such a page to load its scope. Same roles as before.
  await requireAdminScopePage();
  const cohorts = await listNamedCohortOptions();

  return (
    <div className="max-w-3xl">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-text">New assessment</h1>
          <p className="mt-1 text-sm text-text-secondary">
            Saved as a draft. Its terms and who sits it can be changed until it is closed.
          </p>
        </div>
        <ButtonLink href="/admin/assessments" variant="outline">
          Back
        </ButtonLink>
      </div>
      <Card className="p-5">
        <CreateAssessmentForm cohorts={cohorts} />
      </Card>
    </div>
  );
}
