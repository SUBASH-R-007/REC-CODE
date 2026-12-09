/**
 * Who enrols students on a study plan (December 2026), and what each side
 * is told. Shared by the server actions and the student and admin screens.
 *
 *   SELF   a student enrols and leaves on their own (every plan before this)
 *   STAFF  staff enrol and remove students; a student can do neither
 *          (sheets only -- CHECK "StudyPlan_staff_enrollment_sheet_only")
 */

export type EnrollmentMode = "SELF" | "STAFF";

export const ENROLLMENT_MODE_LABELS: Readonly<Record<EnrollmentMode, { label: string; hint: string }>> = Object.freeze({
  SELF: {
    label: "Students enroll themselves",
    hint: "Any student can enroll from the sheet's page, and leave it.",
  },
  STAFF: {
    label: "Staff enroll students",
    hint: "You enroll students from this page, by roll number, class or cohort. Students cannot enroll or leave on their own.",
  },
});

/** Shown when a student tries to enrol in, or leave, a staff-enrolled sheet. */
export const STAFF_ENROLLED_MESSAGES = Object.freeze({
  enroll: "Your staff enroll students in this sheet. Ask them to add you.",
  leave: "Your staff enrolled you in this sheet, so only they can take you off it.",
});
