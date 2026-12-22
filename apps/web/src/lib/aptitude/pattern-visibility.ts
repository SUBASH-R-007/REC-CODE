import type { Prisma } from "@recx/db";

/**
 * Which mock patterns a student may see, open and start (December 2026).
 *
 * A pattern reaches a student only when it is published AND an admin has
 * added it (`visibleToStudents`). The one exception is the student's own
 * sitting already under way: hiding a mock stops NEW sittings, and must not
 * strand somebody mid-paper with a clock running that they can no longer
 * reach.
 *
 * One function, used by the hub, the cover page and the start action, so the
 * three can never disagree about what a student is allowed to open.
 */
export function patternsVisibleTo(userId: string): Prisma.MockPatternWhereInput {
  return {
    status: "PUBLISHED",
    OR: [{ visibleToStudents: true }, { attempts: { some: { userId, status: "IN_PROGRESS" } } }],
  };
}
