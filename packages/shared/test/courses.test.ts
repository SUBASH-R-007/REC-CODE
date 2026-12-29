import { describe, expect, it } from "vitest";
import {
  COURSE_ACCEPT,
  COURSE_GRADE_BANDS,
  COURSE_MAX_PAGES,
  MATERIAL_POLICY,
  answerCorrect,
  courseGrade,
  courseGradeState,
  courseScore,
  decideMaterialPing,
  fileExtension,
  isMaterialId,
  lockedTopics,
  markQuiz,
  materialDirKey,
  materialDone,
  materialPageKey,
  materialSourceKey,
  materialTypeOf,
  mergePagesSeen,
  parseQuizLayout,
  percentOf,
  quizLayout,
  storedAnswers,
  topicReleased,
  videoSecondsRequired,
} from "../src/courses";

/** A seeded random in [0, 1): the same layout every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("course files", () => {
  it("takes documents and videos by extension, case-blind, and nothing else", () => {
    expect(materialTypeOf("Unit 1.PDF")?.kind).toBe("DOCUMENT");
    expect(materialTypeOf("slides.pptx")?.kind).toBe("DOCUMENT");
    expect(materialTypeOf("notes.docx")?.kind).toBe("DOCUMENT");
    expect(materialTypeOf("lab.xlsx")?.kind).toBe("DOCUMENT");
    expect(materialTypeOf("talk.mp4")?.kind).toBe("VIDEO");
    expect(materialTypeOf("talk.webm")?.kind).toBe("VIDEO");
    for (const refused of ["run.exe", "page.html", "image.svg", "noext", ".pdf", "trailing.", "archive.zip", "x.constructor", "x.__proto__"]) {
      expect(materialTypeOf(refused), refused).toBeNull();
    }
  });

  it("reads the last extension only", () => {
    expect(fileExtension("a.tar.gz")).toBe("gz");
    expect(fileExtension("report.pdf.exe")).toBe("exe");
    expect(materialTypeOf("report.pdf.exe")).toBeNull();
  });

  it("offers the picker exactly the extensions it takes", () => {
    expect(COURSE_ACCEPT.split(",")).toContain(".pptx");
    expect(COURSE_ACCEPT.split(",").every((e) => materialTypeOf(`x${e}`) !== null)).toBe(true);
  });

  it("keys a material's files under its own id, and refuses anything else", () => {
    const id = "clx0abc123def456";
    expect(materialSourceKey(id)).toBe(`m/${id}/source`);
    expect(materialPageKey(id, 3)).toBe(`m/${id}/pages/3.jpg`);
    expect(materialDirKey(id)).toBe(`m/${id}`);
    for (const bad of ["../etc", "ABC12345", "a/b/c/d/e", "", "short"]) {
      expect(isMaterialId(bad), bad).toBe(false);
      expect(() => materialSourceKey(bad)).toThrow();
    }
    expect(() => materialPageKey(id, 0)).toThrow();
    expect(() => materialPageKey(id, COURSE_MAX_PAGES + 1)).toThrow();
    expect(() => materialPageKey(id, 1.5)).toThrow();
  });
});

describe("material heartbeats", () => {
  const t0 = new Date("2026-12-15T10:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);

  it("the first ping starts the clock and credits nothing, however much it claims", () => {
    expect(decideMaterialPing({ claimedSeconds: 3_600, lastPingAt: null, now: t0 })).toEqual({ ok: true, credit: 0 });
  });

  it("credits the least of the claim, the wall clock and the per-ping cap", () => {
    expect(decideMaterialPing({ claimedSeconds: 12, lastPingAt: t0, now: at(15_000) })).toEqual({ ok: true, credit: 12 });
    expect(decideMaterialPing({ claimedSeconds: 60, lastPingAt: t0, now: at(15_000) })).toEqual({ ok: true, credit: 15 });
    expect(decideMaterialPing({ claimedSeconds: 600, lastPingAt: t0, now: at(600_000) })).toEqual({
      ok: true,
      credit: MATERIAL_POLICY.maxCreditSeconds,
    });
  });

  it("refuses a ping that comes too soon, saying when to retry", () => {
    expect(decideMaterialPing({ claimedSeconds: 5, lastPingAt: t0, now: at(4_000) })).toEqual({ ok: false, retryAfterMs: 6_000 });
  });

  it("credits nothing for a nonsense claim", () => {
    for (const claimed of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(decideMaterialPing({ claimedSeconds: claimed, lastPingAt: t0, now: at(20_000) })).toEqual({ ok: true, credit: 0 });
    }
  });

  it("a forged client cannot finish a two-minute document faster than two minutes", () => {
    let last: Date | null = null;
    let credited = 0;
    let ms = 0;
    // Claims an hour every 10 s.
    while (credited < MATERIAL_POLICY.defaultMinSeconds) {
      const decision = decideMaterialPing({ claimedSeconds: 3_600, lastPingAt: last, now: at(ms) });
      if (decision.ok) {
        credited += decision.credit;
        last = at(ms);
      }
      ms += 10_000;
    }
    expect(ms - 10_000).toBeGreaterThanOrEqual(MATERIAL_POLICY.defaultMinSeconds * 1000);
  });

  it("keeps the pages seen valid, unique and in order", () => {
    expect(mergePagesSeen([3, 1], [2, 2, 9, 0, -1, 1.5], 4)).toEqual([1, 2, 3]);
    expect(mergePagesSeen([], [], 0)).toEqual([]);
  });
});

describe("when a material is done", () => {
  const doc = { kind: "DOCUMENT" as const, pageCount: 3, durationSeconds: null, minSeconds: 120 };

  it("a document needs every page AND the minimum time", () => {
    expect(materialDone({ ...doc, pagesSeen: [1, 2, 3], activeSeconds: 120 })).toBe(true);
    expect(materialDone({ ...doc, pagesSeen: [1, 2, 3], activeSeconds: 119 })).toBe(false);
    expect(materialDone({ ...doc, pagesSeen: [1, 3], activeSeconds: 999 })).toBe(false);
    // Pages beyond the document do not make up for one not seen.
    expect(materialDone({ ...doc, pagesSeen: [1, 2, 4], activeSeconds: 999 })).toBe(false);
  });

  it("a document not converted yet is never done", () => {
    expect(materialDone({ ...doc, pageCount: null, pagesSeen: [], activeSeconds: 999 })).toBe(false);
  });

  it("a video needs 90% of its length watched", () => {
    const video = { kind: "VIDEO" as const, pageCount: null, durationSeconds: 600, minSeconds: 0, pagesSeen: [] };
    expect(videoSecondsRequired(600)).toBe(540);
    expect(videoSecondsRequired(0.5)).toBe(1);
    expect(materialDone({ ...video, activeSeconds: 540 })).toBe(true);
    expect(materialDone({ ...video, activeSeconds: 539 })).toBe(false);
    expect(materialDone({ ...video, durationSeconds: null, activeSeconds: 9_999 })).toBe(false);
  });
});

describe("quizzes", () => {
  const questions = [
    { id: "q1", options: ["a", "b", "c", "d"], correctIndexes: [2], points: 2 },
    { id: "q2", options: ["yes", "no"], correctIndexes: [0], points: 1 },
    { id: "q3", options: ["x", "y", "z"], correctIndexes: [0, 2], points: 3 },
  ];

  it("lays out every question and option exactly once, shuffled or not", () => {
    const plain = quizLayout(questions, false, seeded(1));
    expect(plain).toEqual([
      { q: "q1", o: [0, 1, 2, 3] },
      { q: "q2", o: [0, 1] },
      { q: "q3", o: [0, 1, 2] },
    ]);
    const mixed = quizLayout(questions, true, seeded(7));
    expect(mixed.map((e) => e.q).sort()).toEqual(["q1", "q2", "q3"]);
    for (const entry of mixed) {
      const q = questions.find((x) => x.id === entry.q)!;
      expect([...entry.o].sort()).toEqual(q.options.map((_, i) => i));
    }
  });

  it("reads a stored layout back, and refuses anything that is not one", () => {
    const layout = quizLayout(questions, true, seeded(3));
    expect(parseQuizLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    for (const bad of [null, {}, "x", [{ q: 1, o: [] }], [{ q: "q1", o: [-1] }], [{ q: "q1", o: [0.5] }], [{ q: "q1" }], [null]]) {
      expect(parseQuizLayout(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("turns display positions into stored indexes through the attempt's own layout", () => {
    const layout = [
      { q: "q1", o: [3, 2, 1, 0] },
      { q: "q2", o: [1, 0] },
    ];
    expect(storedAnswers(layout, { q1: [1], q2: [0, 0] })).toEqual({ q1: [2], q2: [1] });
  });

  it("drops a question it did not show, a position it does not have, and an empty pick", () => {
    const layout = [{ q: "q1", o: [0, 1, 2, 3] }];
    expect(storedAnswers(layout, { q1: [4, -1, 1.5], q9: [0] })).toEqual({});
  });

  it("marks exactly the key: no partial credit, no duplicates", () => {
    expect(answerCorrect([0, 2], [2, 0])).toBe(true);
    expect(answerCorrect([0, 2], [0])).toBe(false);
    expect(answerCorrect([0, 2], [0, 1, 2])).toBe(false);
    expect(answerCorrect([0, 2], [0, 0])).toBe(false);
    expect(answerCorrect([1], undefined)).toBe(false);
  });

  it("scores against the current key, leaving out a question deleted since", () => {
    const layout = quizLayout(questions, false, seeded(1));
    const all = markQuiz(questions, layout, { q1: [2], q2: [1], q3: [0, 2] });
    expect(all).toEqual({ score: 5, maxScore: 6, correct: { q1: true, q2: false, q3: true } });
    const afterDelete = markQuiz(questions.slice(0, 2), layout, { q1: [2], q2: [0] });
    expect(afterDelete).toEqual({ score: 3, maxScore: 3, correct: { q1: true, q2: true } });
  });

  it("gives a percentage, and none for a quiz worth nothing", () => {
    expect(percentOf(5, 6)).toBe(83.3);
    expect(percentOf(0, 0)).toBeNull();
  });
});

describe("topics", () => {
  const now = new Date("2026-12-15T10:00:00Z");

  it("opens a shown topic at its release time, and never a hidden one", () => {
    expect(topicReleased({ hidden: false, releaseAt: null }, now)).toBe(true);
    expect(topicReleased({ hidden: false, releaseAt: now }, now)).toBe(true);
    expect(topicReleased({ hidden: false, releaseAt: new Date(now.getTime() + 1) }, now)).toBe(false);
    expect(topicReleased({ hidden: true, releaseAt: null }, now)).toBe(false);
  });

  it("locks nothing in a course that is not sequential", () => {
    expect(lockedTopics(false, [{ id: "a", released: true, requiredLeft: 3 }, { id: "b", released: true, requiredLeft: 0 }]).size).toBe(0);
  });

  it("locks every released topic after the first one with required work left", () => {
    const locked = lockedTopics(true, [
      { id: "a", released: true, requiredLeft: 0 },
      { id: "b", released: true, requiredLeft: 2 },
      { id: "c", released: true, requiredLeft: 0 },
      { id: "d", released: false, requiredLeft: 5 },
      { id: "e", released: true, requiredLeft: 0 },
    ]);
    expect([...locked]).toEqual(["c", "e"]);
  });

  it("does not let an unreleased topic block the ones after it", () => {
    const locked = lockedTopics(true, [
      { id: "a", released: false, requiredLeft: 4 },
      { id: "b", released: true, requiredLeft: 0 },
    ]);
    expect(locked.size).toBe(0);
  });
});

describe("course score and grade", () => {
  it("has nothing to say about a course with nothing graded", () => {
    expect(courseScore({ quizWeight: 70, quizzes: [], problems: [] })).toBeNull();
    expect(courseGrade(null)).toBeNull();
  });

  it("weights the graded quizzes and the coding problems", () => {
    expect(
      courseScore({
        quizWeight: 70,
        quizzes: [
          { best: 8, max: 10 },
          { best: null, max: 10 },
        ],
        problems: [{ solved: true }, { solved: false }],
      }),
    ).toBe(43); // 0.4 * 70 + 0.5 * 30
  });

  it("uses one kind alone when the course has only that kind, whatever the weight", () => {
    expect(courseScore({ quizWeight: 70, quizzes: [], problems: [{ solved: true }, { solved: true }, { solved: false }, { solved: false }] })).toBe(50);
    expect(courseScore({ quizWeight: 0, quizzes: [{ best: 9, max: 10 }], problems: [] })).toBe(90);
  });

  it("never credits more than a quiz is worth", () => {
    expect(courseScore({ quizWeight: 100, quizzes: [{ best: 50, max: 10 }], problems: [] })).toBe(100);
  });

  it("maps scores onto the college's letters at their band edges", () => {
    const cases: Array<[number, string]> = [
      [100, "O"],
      [91, "O"],
      [90.9, "A+"],
      [81, "A+"],
      [71, "A"],
      [61, "B+"],
      [56, "B"],
      [55.9, "C"],
      [50, "C"],
      [49.9, "U"],
      [0, "U"],
    ];
    for (const [score, grade] of cases) expect(courseGrade(score), String(score)).toBe(grade);
    expect(COURSE_GRADE_BANDS.at(-1)).toEqual({ grade: "U", from: 0 });
  });
});

describe("whether students see a course's grades", () => {
  it("is off, hidden until published, or shown", () => {
    const at = new Date("2026-12-29T00:00:00Z");
    expect(courseGradeState({ gradesEnabled: true, gradesPublishedAt: null })).toBe("HIDDEN");
    expect(courseGradeState({ gradesEnabled: true, gradesPublishedAt: at })).toBe("SHOWN");
    expect(courseGradeState({ gradesEnabled: false, gradesPublishedAt: null })).toBe("OFF");
    // The database refuses this one; off still wins.
    expect(courseGradeState({ gradesEnabled: false, gradesPublishedAt: at })).toBe("OFF");
  });
});
