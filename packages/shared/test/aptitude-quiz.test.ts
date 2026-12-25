import { describe, expect, it } from "vitest";
import {
  answersWait,
  APTITUDE_QUIZ_GRACE_MS,
  aptitudeQuizDrawSchema,
  aptitudeQuizSettingsSchema,
  attemptEndsAt,
  attemptOver,
  drawShortfalls,
  layoutPaper,
  leftTooOften,
  markPaper,
  mayShow,
  nextPractice,
  parsePaper,
  parseStoredAnswers,
  pickDraws,
  quizPhase,
  storeResponses,
  type PracticeCandidate,
  type QuizClock,
} from "../src/aptitude-quiz";
import { xoshiro128ss } from "../src/exam-randomise";
import type { AnswerKey } from "../src/aptitude-grading";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 25, 9, minutes));
const quiz = (over: Partial<QuizClock> = {}): QuizClock => ({ status: "PUBLISHED", opensAt: at(0), closesAt: at(60), closedAt: null, ...over });

const settings = {
  title: "Percentages, week 1",
  instructions: "",
  opensAt: null,
  closesAt: null,
  timeLimitMinutes: 20,
  maxAttempts: 1,
  passPercent: 50,
  marksPerCorrect: 1,
  negativePercent: 25,
  shuffleQuestions: true,
  shuffleOptions: true,
  showMarks: "AFTER_SUBMIT",
  showAnswers: "AFTER_CLOSE",
  restricted: false,
  maxLeaves: null,
  accessCode: null,
} as const;

describe("quiz settings", () => {
  it("accepts a plain quiz and tidies the code", () => {
    expect(aptitudeQuizSettingsSchema.parse({ ...settings, accessCode: " hall7 " }).accessCode).toBe("HALL7");
  });
  it.each([
    ["closing before opening", { opensAt: at(10), closesAt: at(5) }, "closesAt"],
    ["a leave limit without restricted mode", { maxLeaves: 3 }, "maxLeaves"],
    ["answers before marks", { showMarks: "AFTER_CLOSE", showAnswers: "AFTER_SUBMIT" }, "showAnswers"],
    ["answers when marks are never shown", { showMarks: "NEVER", showAnswers: "AFTER_CLOSE" }, "showAnswers"],
    ["a short code", { accessCode: "AB" }, "accessCode"],
    ["a penalty over the whole question", { negativePercent: 120 }, "negativePercent"],
  ])("refuses %s", (_name, patch, path) => {
    const result = aptitudeQuizSettingsSchema.safeParse({ ...settings, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([path]);
  });
  it("a draw names an area or a topic, not both", () => {
    const draw = { area: null, topic: null, difficulty: null, quizOnlyPool: false, count: 5 };
    expect(aptitudeQuizDrawSchema.safeParse(draw).success).toBe(true);
    expect(aptitudeQuizDrawSchema.safeParse({ ...draw, area: "VERBAL", topic: "CLOZE" }).success).toBe(false);
  });
});

describe("when a quiz is open", () => {
  it("goes upcoming, open, over", () => {
    expect(quizPhase(quiz(), at(-1))).toBe("upcoming");
    expect(quizPhase(quiz(), at(0))).toBe("open");
    expect(quizPhase(quiz(), at(60))).toBe("over");
    expect(quizPhase(quiz({ status: "DRAFT" }), at(1))).toBe("draft");
    expect(quizPhase(quiz({ status: "CLOSED", closedAt: at(5) }), at(6))).toBe("over");
    expect(quizPhase(quiz({ opensAt: null, closesAt: null }), at(999))).toBe("open");
  });

  it("an attempt ends at its own limit or the quiz's closing, whichever is first", () => {
    expect(attemptEndsAt({ deadlineAt: at(20) }, quiz())).toEqual(at(20));
    expect(attemptEndsAt({ deadlineAt: at(80) }, quiz())).toEqual(at(60));
    expect(attemptEndsAt({ deadlineAt: null }, quiz({ closesAt: null }))).toBeNull();
    // Staff moved the closing time later: the attempt gets the extra time.
    expect(attemptEndsAt({ deadlineAt: at(80) }, quiz({ closesAt: at(70) }))).toEqual(at(70));
  });

  it("gives a late hand-in its grace, but not after staff close the quiz", () => {
    const grace = APTITUDE_QUIZ_GRACE_MS;
    expect(attemptOver({ deadlineAt: at(20) }, quiz(), new Date(at(20).getTime() + grace - 1))).toBeNull();
    expect(attemptOver({ deadlineAt: at(20) }, quiz(), new Date(at(20).getTime() + grace))).toEqual({ ending: "TIME", at: at(20) });
    expect(attemptOver({ deadlineAt: at(20) }, quiz({ status: "CLOSED", closedAt: at(10) }), at(10))).toEqual({ ending: "STAFF", at: at(10) });
    // Its own time was already up when staff closed it.
    expect(attemptOver({ deadlineAt: at(5) }, quiz({ status: "CLOSED", closedAt: at(10) }), at(10))?.ending).toBe("TIME");
  });

  it("shows marks and answers when it was told to", () => {
    expect(mayShow("AFTER_SUBMIT", quiz(), at(10))).toBe(true);
    expect(mayShow("AFTER_CLOSE", quiz(), at(10))).toBe(false);
    expect(mayShow("AFTER_CLOSE", quiz(), at(60))).toBe(true);
    expect(mayShow("NEVER", quiz(), at(99))).toBe(false);
  });

  it("worked answers wait for the attempts they would help with, until the quiz is over", () => {
    const rule = (over: object) => ({ ...quiz(), showAnswers: "AFTER_SUBMIT" as const, maxAttempts: 2, ...over });
    const done = { submittedAt: at(5) };
    const running = { submittedAt: null };
    expect(answersWait(rule({ showAnswers: "NEVER" }), [done], at(99))).toMatch(/does not show/);
    expect(answersWait(rule({ showAnswers: "AFTER_CLOSE" }), [done, done], at(10))).toMatch(/has closed/);
    expect(answersWait(rule({}), [done], at(10))).toMatch(/every attempt/);
    expect(answersWait(rule({}), [done, running], at(10))).toMatch(/you have open/);
    expect(answersWait(rule({}), [done, done], at(10))).toBeNull();
    expect(answersWait(rule({ maxAttempts: null }), [done], at(10))).toBeNull();
    expect(answersWait(rule({}), [done], at(60))).toBeNull();
  });

  it("hands in on the leave after the last allowed one, only in restricted mode", () => {
    expect(leftTooOften({ restricted: true, maxLeaves: 2 }, 2)).toBe(false);
    expect(leftTooOften({ restricted: true, maxLeaves: 2 }, 3)).toBe(true);
    expect(leftTooOften({ restricted: true, maxLeaves: null }, 99)).toBe(false);
    expect(leftTooOften({ restricted: false, maxLeaves: 2 }, 99)).toBe(false);
  });
});

describe("the paper", () => {
  const q = (id: string, passageId: string | null = null, optionCount = 4) => ({ id, passageId, optionCount });

  it("keeps the given order when nothing is shuffled", () => {
    const paper = layoutPaper([q("a"), q("b", null, 0)], { shuffleQuestions: false, shuffleOptions: false }, Math.random);
    expect(paper).toEqual([
      { q: "a", o: [0, 1, 2, 3] },
      { q: "b", o: [] },
    ]);
    expect(parsePaper(JSON.parse(JSON.stringify(paper)))).toEqual(paper);
  });

  it("never splits a passage's questions, whatever the shuffle", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const ids = layoutPaper(
        [q("a"), q("p1", "P"), q("b"), q("p2", "P"), q("c"), q("p3", "P")],
        { shuffleQuestions: true, shuffleOptions: true },
        xoshiro128ss(seed),
      ).map((e) => e.q);
      const first = ids.indexOf("p1");
      expect(ids.slice(first, first + 3)).toEqual(["p1", "p2", "p3"]);
      expect([...ids].sort()).toEqual(["a", "b", "c", "p1", "p2", "p3"]);
    }
  });

  it("reads anything that is not a paper as empty", () => {
    for (const bad of [null, {}, [1], [{ q: 1, o: [] }], [{ q: "a", o: ["x"] }]]) expect(parsePaper(bad)).toEqual([]);
  });

  const pool = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

  it("a wide draw does not starve a narrow one", () => {
    const easy = pool("e", 5);
    const draws = [
      { key: "wide", count: 10, pool: [...easy, ...pool("x", 10)] },
      { key: "narrow", count: 5, pool: easy },
    ];
    expect(drawShortfalls(draws, new Set())).toEqual([]);
    for (let seed = 1; seed <= 100; seed++) {
      const ids = pickDraws(draws, new Set(), xoshiro128ss(seed))!;
      expect(new Set(ids).size).toBe(15);
      expect(ids.slice(10).sort()).toEqual(easy);
    }
  });

  it("a quiz that passes the check can always be filled", () => {
    const random = xoshiro128ss(7);
    const bank = pool("q", 24);
    let passed = 0;
    for (let i = 0; i < 400; i++) {
      const draws = Array.from({ length: 3 }, (_, d) => ({
        key: String(d),
        count: 1 + Math.floor(random() * 5),
        pool: bank.filter(() => random() < 0.45),
      }));
      const named = new Set(bank.filter(() => random() < 0.1));
      if (drawShortfalls(draws, named).length > 0) continue;
      passed++;
      const ids = pickDraws(draws, named, random);
      expect(ids).not.toBeNull();
      expect(new Set(ids).size).toBe(ids!.length);
      expect(ids!.some((id) => named.has(id))).toBe(false);
    }
    expect(passed).toBeGreaterThan(50);
  });

  it("says which draw is short, and by how much", () => {
    expect(drawShortfalls([{ key: "a", count: 4, pool: ["1", "2", "3"] }], new Set(["1"]))).toEqual([{ key: "a", wanted: 4, sure: 2 }]);
    expect(pickDraws([{ key: "a", count: 4, pool: ["1", "2", "3"] }], new Set(), Math.random)).toBeNull();
  });
});

describe("answers and marks", () => {
  const paper = [
    { q: "one", o: [2, 0, 1] },
    { q: "many", o: [0, 1, 2] },
    { q: "num", o: [] },
  ];
  const keys = new Map<string, AnswerKey>([
    ["one", { kind: "SINGLE_CHOICE", correctOptionIndexes: [2], numericAnswer: null, numericTolerance: null }],
    ["many", { kind: "MULTI_CHOICE", correctOptionIndexes: [0, 1], numericAnswer: null, numericTolerance: null }],
    ["num", { kind: "NUMERIC_ENTRY", correctOptionIndexes: [], numericAnswer: "12.5", numericTolerance: "0.1" }],
  ]);
  const pick = (picks: number[], number: number | null = null, marked = false) => ({ picks, number, marked });

  it("maps what was shown back to the question's own options", () => {
    expect(storeResponses(paper, { one: pick([0]), num: pick([1], 12.5), ghost: pick([0]) })).toEqual({
      one: { s: [2], n: null },
      num: { s: [], n: 12.5 },
    });
  });

  it("drops positions the student was not shown, and keeps a bare mark", () => {
    expect(storeResponses(paper, { one: pick([7]), many: pick([], null, true) })).toEqual({ many: { s: [], n: null, m: true } });
    // Not a way to reach an inherited property.
    expect(storeResponses([{ q: "constructor", o: [0] }], {})).toEqual({});
  });

  it("reads stored answers back and drops what is not one", () => {
    const stored = storeResponses(paper, { one: pick([1], null, true) });
    expect(parseStoredAnswers(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    expect(parseStoredAnswers({ a: 1, b: { s: "x" } })).toEqual({});
  });

  it("marks right, wrong and blank, with negative marking", () => {
    const marks = markPaper(paper, keys, { one: { s: [2], n: null }, many: { s: [0], n: null } }, { marksPerCorrect: 4, negativeMarkFraction: 0.25 });
    expect(marks).toMatchObject({ score: 3, maxScore: 12, percent: 25, correct: 1, wrong: 1, unanswered: 1 });
    expect(marks.states).toEqual({ one: "CORRECT", many: "WRONG", num: "UNANSWERED" });
  });

  it("a total below zero is kept, and shown as 0%", () => {
    const marks = markPaper(paper, keys, { one: { s: [0], n: null } }, { marksPerCorrect: 1, negativeMarkFraction: 0.5 });
    expect(marks.score).toBe(-0.5);
    expect(marks.percent).toBe(0);
  });
});

describe("what practice offers next", () => {
  const seen = (id: string, lastCorrect: boolean, minutes: number, saved = false): PracticeCandidate => ({ id, lastCorrect, lastAnsweredAt: at(minutes), saved });
  const fresh = (id: string, saved = false): PracticeCandidate => ({ id, lastCorrect: null, lastAnsweredAt: null, saved });
  const rank = (id: string) => id;
  const none = new Set<string>();

  it("new first, then the oldest mistake, then the oldest right answer", () => {
    const all = [seen("r1", true, 1), seen("w2", false, 5), seen("w1", false, 3), fresh("n2"), fresh("n1")];
    const order: string[] = [];
    for (let i = 0; i < 5; i++) order.push(nextPractice(all, "all", new Set(order), rank)!);
    expect(order).toEqual(["n1", "n2", "w1", "w2", "r1"]);
    expect(nextPractice(all, "all", new Set(order), rank)).toBeNull();
  });

  it("keeps to the set that was asked for", () => {
    const all = [seen("r", true, 1), seen("w", false, 2, true), fresh("n")];
    expect(nextPractice(all, "wrong", none, rank)).toBe("w");
    expect(nextPractice(all, "saved", none, rank)).toBe("w");
    expect(nextPractice(all, "new", none, rank)).toBe("n");
    expect(nextPractice([seen("r", true, 1)], "wrong", none, rank)).toBeNull();
  });
});
