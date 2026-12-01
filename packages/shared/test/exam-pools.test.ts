import { describe, expect, it } from "vitest";
import { drawFromPool, drawPaper, drawnVersions, questionVersionFor } from "../src/exam-pools";

/**
 * Question pools: one question number, several problems, one per candidate,
 * and never the same problem for two candidates who start one after the
 * other. These are the rules the department asked for, held without a
 * database: `startOrResumeAttempt` supplies the predecessor and the lock.
 */

const POOL = ["pv-a", "pv-b", "pv-c"] as const;

describe("drawFromPool", () => {
  it("a pool of one is an ordinary question: always that problem, even when told to avoid it", () => {
    for (let seed = 0; seed < 50; seed++) {
      expect(drawFromPool({ pool: ["pv-only"], seed, position: 1 })).toBe("pv-only");
      expect(drawFromPool({ pool: ["pv-only"], avoid: ["pv-only"], seed, position: 1 })).toBe("pv-only");
    }
  });

  it("never gives the problem it was told to avoid, while the pool has another", () => {
    for (let seed = 0; seed < 2_000; seed++) {
      for (const avoid of POOL) {
        expect(drawFromPool({ pool: POOL, avoid: [avoid], seed, position: 2 })).not.toBe(avoid);
      }
      expect(drawFromPool({ pool: ["pv-a", "pv-b"], avoid: ["pv-a"], seed, position: 2 })).toBe("pv-b");
    }
  });

  it("is deterministic for a seed, so a disputed draw can be re-derived", () => {
    for (let seed = 0; seed < 200; seed++) {
      const once = drawFromPool({ pool: POOL, avoid: ["pv-b"], seed, position: 3 });
      expect(drawFromPool({ pool: POOL, avoid: ["pv-b"], seed, position: 3 })).toBe(once);
    }
  });

  it("is random: every problem of the pool is drawn, in roughly even shares", () => {
    const counts = new Map<string, number>();
    for (let seed = 0; seed < 3_000; seed++) {
      const drawn = drawFromPool({ pool: POOL, seed: seed * 7_919, position: 1 });
      counts.set(drawn, (counts.get(drawn) ?? 0) + 1);
    }
    for (const version of POOL) {
      // 1,000 expected; a fair draw lands well inside this.
      expect(counts.get(version)).toBeGreaterThan(800);
      expect(counts.get(version)).toBeLessThan(1_200);
    }
  });

  it("gives an unsatisfiable avoid list a fair draw rather than no paper", () => {
    expect(POOL).toContain(drawFromPool({ pool: POOL, avoid: [...POOL], seed: 9, position: 1 }));
  });

  it("does not weight a problem listed twice", () => {
    const counts = new Map<string, number>();
    for (let seed = 0; seed < 2_000; seed++) {
      const drawn = drawFromPool({ pool: ["pv-a", "pv-a", "pv-a", "pv-b"], seed: seed * 104_729, position: 1 });
      counts.set(drawn, (counts.get(drawn) ?? 0) + 1);
    }
    expect(counts.get("pv-a")).toBeLessThan(1_250);
    expect(counts.get("pv-b")).toBeGreaterThan(750);
  });

  it("refuses an empty pool", () => {
    expect(() => drawFromPool({ pool: [], seed: 1, position: 1 })).toThrow(/cannot be empty/);
  });
});

describe("drawPaper: a hall of candidates starting one after another", () => {
  const paper = [
    { id: "q1", position: 1, pool: ["pv-1"] },
    { id: "q2", position: 2, pool: ["pv-2a", "pv-2b"] },
    { id: "q3", position: 3, pool: ["pv-3a", "pv-3b", "pv-3c", "pv-3d"] },
  ];

  it("no two consecutive candidates ever share a pooled problem, and an ordinary question is everybody's", () => {
    let previous: Map<string, string> | null = null;
    const seen = new Map<string, Set<string>>();
    for (let candidate = 0; candidate < 500; candidate++) {
      // Seeds as `attemptSeed` produces them: unrelated 32-bit integers.
      const seed = (Math.imul(candidate + 1, 0x9e37_79b9) ^ 0x1234_5678) >>> 0;
      const drawn = drawPaper({ questions: paper, previous, seed });
      expect(drawn.get("q1")).toBe("pv-1");
      if (previous !== null) {
        expect(drawn.get("q2")).not.toBe(previous.get("q2"));
        expect(drawn.get("q3")).not.toBe(previous.get("q3"));
      }
      for (const [question, version] of drawn) {
        const set = seen.get(question) ?? new Set<string>();
        set.add(version);
        seen.set(question, set);
      }
      previous = drawn;
    }
    // And still random: every problem of every pool reaches somebody.
    expect(seen.get("q2")).toEqual(new Set(["pv-2a", "pv-2b"]));
    expect(seen.get("q3")).toEqual(new Set(["pv-3a", "pv-3b", "pv-3c", "pv-3d"]));
  });

  it("the first candidate, or a question the predecessor did not have, avoids nothing", () => {
    const first = drawPaper({ questions: paper, previous: null, seed: 42 });
    expect(paper[2]!.pool).toContain(first.get("q3"));
    const unrelated = drawPaper({ questions: paper, previous: new Map([["q-gone", "pv-2a"]]), seed: 42 });
    expect(unrelated).toEqual(first);
  });

  it("reads a predecessor straight from their frozen layout", () => {
    const layoutQuestions = [
      { questionId: "q2", problemVersionId: "pv-2b" },
      { questionId: "q3", problemVersionId: "pv-3c" },
    ];
    expect(drawnVersions(layoutQuestions)).toEqual(
      new Map([
        ["q2", "pv-2b"],
        ["q3", "pv-3c"],
      ]),
    );
  });
});

describe("questionVersionFor: which problem a finished paper is marked against", () => {
  const question = { id: "q2", problemVersionId: "pv-2a", alternatives: [{ problemVersionId: "pv-2b" }] };

  it("believes the layout", () => {
    expect(
      questionVersionFor({ question, drawn: new Map([["q2", "pv-2b"]]), answered: (v) => v === "pv-2a" }),
    ).toBe("pv-2b");
  });

  it("without a readable layout, finds the pooled problem the candidate answered", () => {
    expect(questionVersionFor({ question, drawn: null, answered: (v) => v === "pv-2b" })).toBe("pv-2b");
  });

  it("falls back to the question's own problem, which is every question that never had a pool", () => {
    expect(questionVersionFor({ question, drawn: null, answered: () => false })).toBe("pv-2a");
    expect(
      questionVersionFor({ question: { id: "q1", problemVersionId: "pv-1" }, drawn: new Map(), answered: () => false }),
    ).toBe("pv-1");
  });
});
