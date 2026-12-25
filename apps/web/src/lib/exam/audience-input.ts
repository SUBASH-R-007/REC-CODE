import { z } from "zod";

/**
 * One class as an audience form sends it, for an assessment and an aptitude
 * quiz alike: a batch, a department or both, and a section only within both.
 * An empty box is "every value".
 */
export const classTargetSchema = z
  .object({
    batchYear: z
      .union([z.string().trim(), z.number(), z.null()])
      .transform((value, ctx) => {
        if (value === null || value === "") return null;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 2000 || n > 2100) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A batch must be a year between 2000 and 2100." });
          return z.NEVER;
        }
        return n;
      }),
    departmentCode: z
      .string()
      .trim()
      .max(16, "A department code is at most 16 characters.")
      .nullable()
      .transform((v) => v || null),
    section: z
      .string()
      .trim()
      .max(4, "A section is at most 4 characters.")
      .nullable()
      .transform((v) => v || null),
  })
  .superRefine((value, ctx) => {
    if (value.batchYear === null && value.departmentCode === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Each class needs a batch, a department, or both." });
    }
    if (value.section !== null && (value.batchYear === null || value.departmentCode === null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A section needs a batch and a department too." });
    }
  });
