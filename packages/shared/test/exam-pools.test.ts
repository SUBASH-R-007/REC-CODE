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

describe("drawPaper: random sets (n of K, never one twice)", () => {
  // Three numbers drawing from six problems, beside an ordinary question.
  const paper = [
    { id: "q1", position: 1, pool: ["pv-1"] },
    { id: "s2", position: 2, pool: ["pv-a", "pv-d"], group: "set-1" },
    { id: "s3", position: 3, pool: ["pv-b", "pv-e"], group: "set-1" },
    { id: "s4", position: 4, pool: ["pv-c", "pv-f"], group: "set-1" },
  ];
  const SET = ["pv-a", "pv-b", "pv-c", "pv-d", "pv-e", "pv-f"];
  const setOf = (drawn: Map<string, string>) => ["s2", "s3", "s4"].map((id) => drawn.get(id)!);

  it("gives every candidate as many DIFFERENT problems as the set has numbers, all from the set", () => {
    for (let seed = 0; seed < 2_000; seed++) {
      const drawn = drawPaper({ questions: paper, previous: null, seed: seed * 2_654_435_761 });
      const set = setOf(drawn);
      expect(new Set(set).size).toBe(3);
      for (const version of set) expect(SET).toContain(version);
      expect(drawn.get("q1")).toBe("pv-1");
    }
  });

  it("any problem may land at any of the set's numbers, not only its own pool's", () => {
    const at = new Map<string, Set<string>>();
    for (let seed = 0; seed < 3_000; seed++) {
      const drawn = drawPaper({ questions: paper, previous: null, seed: seed * 7_919 + 1 });
      for (const id of ["s2", "s3", "s4"]) {
        const seen = at.get(id) ?? new Set<string>();
        seen.add(drawn.get(id)!);
        at.set(id, seen);
      }
    }
    for (const id of ["s2", "s3", "s4"]) expect([...at.get(id)!].sort()).toEqual(SET);
  });

  it("two candidates starting one after the other share no problem while the set has enough to go round", () => {
    let previous: Map<string, string> | null = null;
    for (let candidate = 0; candidate < 1_000; candidate++) {
      const drawn = drawPaper({ questions: paper, previous, seed: (candidate * 2_246_822_519) >>> 0 });
      if (previous !== null) {
        const before = new Set(setOf(previous));
        for (const version of setOf(drawn)) expect(before.has(version)).toBe(false);
      }
      previous = drawn;
    }
  });

  it("with fewer than twice as many problems as numbers, reuses as few of the predecessor's as it can", () => {
    const tight = [
      { id: "t1", position: 1, pool: ["pv-a", "pv-d"], group: "g" },
      { id: "t2", position: 2, pool: ["pv-b"], group: "g" },
      { id: "t3", position: 3, pool: ["pv-c"], group: "g" },
    ];
    const previous = new Map([
      ["t1", "pv-a"],
      ["t2", "pv-b"],
      ["t3", "pv-c"],
    ]);
    for (let seed = 0; seed < 500; seed++) {
      const drawn = drawPaper({ questions: tight, previous, seed });
      const set = ["t1", "t2", "t3"].map((id) => drawn.get(id)!);
      expect(new Set(set).size).toBe(3);
      expect(set).toContain("pv-d");
    }
  });

  it("is deterministic for a seed", () => {
    for (let seed = 0; seed < 200; seed++) {
      const once = drawPaper({ questions: paper, previous: null, seed });
      expect(drawPaper({ questions: paper, previous: null, seed })).toEqual(once);
    }
  });

  it("is random: every problem of the set is given to roughly half the cohort", () => {
    const counts = new Map<string, number>();
    for (let seed = 0; seed < 3_000; seed++) {
      for (const version of setOf(drawPaper({ questions: paper, previous: null, seed: seed * 104_729 }))) {
        counts.set(version, (counts.get(version) ?? 0) + 1);
      }
    }
    // 3 of 6 each time: 1,500 expected per problem.
    for (const version of SET) {
      expect(counts.get(version)).toBeGreaterThan(1_300);
      expect(counts.get(version)).toBeLessThan(1_700);
    }
  });

  it("two sets on one paper draw independently and never share a problem", () => {
    const two = [
      { id: "a1", position: 1, pool: ["pv-a1", "pv-a2"], group: "A" },
      { id: "a2", position: 2, pool: ["pv-a3"], group: "A" },
      { id: "b1", position: 3, pool: ["pv-b1", "pv-b2", "pv-b3"], group: "B" },
    ];
    for (let seed = 0; seed < 500; seed++) {
      const drawn = drawPaper({ questions: two, previous: null, seed });
      expect(["pv-a1", "pv-a2", "pv-a3"]).toContain(drawn.get("a1"));
      expect(["pv-a1", "pv-a2", "pv-a3"]).toContain(drawn.get("a2"));
      expect(drawn.get("a1")).not.toBe(drawn.get("a2"));
      expect(["pv-b1", "pv-b2", "pv-b3"]).toContain(drawn.get("b1"));
    }
  });
});
