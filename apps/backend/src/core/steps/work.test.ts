import { describe, it, expect } from "vitest";
import { adequacyNeeded, adequateQuestionCount, remainingWork } from "./work";
import { deriveState, type HistoryTask } from "./state";
import type { ModuleCatalog, SourceOption } from "./types";

const bank = (slug: string, questions: number | null): SourceOption => ({
  packageSlug: slug, packageId: `p-${slug}`, resourceIds: [`res-${slug}`], kind: "questions",
  minutes: 0, questions, minutesPerQuestion: 3, answerReviewPerQuestion: 1, label: slug,
});
const read = (slug: string, minutes: number): SourceOption => ({
  packageSlug: slug, packageId: `p-${slug}`, resourceIds: [], kind: "read", minutes, label: slug,
});
// s1 = 60, s3 = 20; adequate2 = 120 min (30 q at 4 min), adequate4 = 240 (60 q).
const mod = (banks: SourceOption[]): ModuleCatalog => ({
  readingId: "r1", topicId: "t1", topicOrder: 1, readingOrder: 1, examWeight: 0.1,
  options: { 1: [read("mm", 60)], 2: banks, 3: [read("mm", 20)], 4: banks },
});
let n = 0;
const task = (o: Partial<HistoryTask>): HistoryTask => ({
  id: `t${++n}`, date: "2026-01-01", kind: "read", step: null, round: null, readingIds: ["r1"],
  status: "done", minutes: 0, answered: 0, correct: 0, answerReviewDone: true, packageSlug: "uw", ...o,
});
const work = (cat: ModuleCatalog[], tasks: HistoryTask[] = []) =>
  remainingWork(cat, deriveState(cat, tasks, [], []));
const sig = (w: ReturnType<typeof work>) => w.map((i) => `${i.step}:${i.kind}:${i.minutes}`);

describe("remainingWork", () => {
  it("fresh module: read, questions, answer review, review, questions, answer review", () => {
    const w = work([mod([bank("uw", 200)])]);
    expect(sig(w)).toEqual(["1:read:60", "2:questions:90", "2:answer-review:30", "3:review:20",
      "4:questions:180", "4:answer-review:60"]);
    expect(w.every((i) => i.extraReason === null)).toBe(true);
    // dependency order
    expect(w[1].after).toContain(w[0].id);
    expect(w[2].after).toEqual([w[1].id]);
    expect(w[3].after).toEqual(expect.arrayContaining([w[1].id, w[2].id]));
    expect(w[4].after).toContain(w[3].id);
  });

  it("a bank that runs out continues on the next package without becoming an extra", () => {
    const w = work([mod([bank("uw", 20), bank("kaplan", 100)])]);
    const q = w.filter((i) => i.step === 2 && i.kind === "questions");
    expect(q.map((i) => [i.packageId, i.questions, i.extraReason])).toEqual([
      ["p-uw", 20, null], ["p-kaplan", 10, null],
    ]);
  });

  it("a short bank with no unlimited source stays plannable on the last package", () => {
    const w = work([mod([bank("uw", 10)])]);
    const total = w.filter((i) => i.step === 2 && i.kind === "questions").reduce((a, i) => a + i.questions!, 0);
    expect(total).toBe(30);
  });

  it("top-up after 24/40 asks 20 questions (capped) tagged top-up-80", () => {
    const cat = [mod([bank("uw", 200)])];
    const w = work(cat, [
      task({ kind: "read", step: 1, minutes: 60 }),
      task({ kind: "questions", step: 2, minutes: 120, answered: 40, correct: 24, packageSlug: "uw" }),
    ]);
    const q = w.filter((i) => i.step === 2 && i.kind === "questions");
    expect(q).toHaveLength(1);
    expect(q[0].questions).toBe(20);
    expect(q[0].extraReason).toBe("top-up-80");
    expect(w.some((i) => i.step === 1)).toBe(false);
  });

  it("adequacy shortfall is tagged top-up-adequacy", () => {
    const w = work([mod([bank("uw", 200)])], [
      task({ kind: "questions", step: 2, minutes: 36, answered: 12, correct: 12, packageSlug: "uw" }),
    ]);
    const q = w.find((i) => i.step === 2 && i.kind === "questions")!;
    expect(q.extraReason).toBe("top-up-adequacy");
    expect(q.questions).toBe(18); // 120 - 48 = 72 min short at 4 min
  });

  it("used questions are not drawn again", () => {
    const w = work([mod([bank("uw", 40), bank("kaplan", 100)])], [
      task({ kind: "questions", step: 2, minutes: 120, answered: 30, correct: 20, packageSlug: "uw" }),
    ]);
    const q = w.filter((i) => i.step === 2 && i.kind === "questions");
    expect(q[0].packageId).toBe("p-uw");
    expect(q[0].questions).toBe(10);
    expect(q[1].extraReason).toBe("top-up-80");
  });

  it("owed answer review becomes its own item", () => {
    const w = work([mod([bank("uw", 200)])], [
      task({ kind: "questions", step: 2, minutes: 90, answered: 30, correct: 27, answerReviewDone: false }),
    ]);
    const ar = w.find((i) => i.extraReason === "answer-review-owed")!;
    expect(ar.kind).toBe("answer-review");
    expect(ar.minutes).toBe(30);
    expect(w.some((i) => i.step === 2 && i.kind === "questions")).toBe(false);
  });

  it("the owed review item carries the day it may start", () => {
    const w = work([mod([bank("uw", 200)])], [
      task({ kind: "questions", step: 2, date: "2026-01-05", minutes: 90, answered: 30, correct: 27, answerReviewDone: false }),
    ]);
    expect(w.find((i) => i.extraReason === "answer-review-owed")!.notBefore).toBe("2026-01-06");
  });

  it("an exemption puts a review before the fresh round", () => {
    const w = work([mod([bank("uw", 500)])], [
      task({ kind: "questions", step: 2, minutes: 180, answered: 60, correct: 40, packageSlug: "uw" }),
    ]);
    const rev = w.find((i) => i.extraReason === "exemption-review")!;
    const q = w.find((i) => i.step === 2 && i.kind === "questions")!;
    expect(q.round).toBe(2);
    expect(q.after).toContain(rev.id);
    expect(q.questions).toBe(30);
    expect(w.filter((i) => i.step === 3)).toHaveLength(1);
  });

  it("question banks are shared by step 2 and step 4 within one plan", () => {
    const w = work([mod([bank("uw", 40), bank("kaplan", 100)])]);
    const q = (s: number) => w.filter((i) => i.step === s && i.kind === "questions")
      .map((i) => [i.packageId, i.questions, i.extraReason]);
    expect(q(2)).toEqual([["p-uw", 30, null]]);
    expect(q(4)).toEqual([["p-uw", 10, null], ["p-kaplan", 50, null]]);
  });

  it("a fresh round after an exemption never reuses questions from earlier rounds", () => {
    const w = work([mod([bank("uw", 70), bank("kaplan", 100)])], [
      task({ kind: "questions", step: 2, minutes: 180, answered: 60, correct: 40, packageSlug: "uw" }),
    ]);
    const q = w.filter((i) => i.step === 2 && i.kind === "questions");
    expect(q.map((i) => [i.packageId, i.questions])).toEqual([["p-uw", 10], ["p-kaplan", 20]]);
  });

  it("top-up is capped so the round reaches 2x adequate and trips the exemption", () => {
    const w = work([mod([bank("uw", 500)])], [
      task({ kind: "questions", step: 2, minutes: 120, answered: 40, correct: 24, packageSlug: "uw" }),
    ]);
    const q = w.find((i) => i.step === 2 && i.kind === "questions")!;
    // credited 160 min, cap 240: 20 questions at 4 min
    expect(q.questions).toBe(20);
  });

  it("a fully passed module has no work", () => {
    const w = work([mod([bank("uw", 500)])], [
      task({ kind: "read", step: 1, minutes: 60, date: "2026-01-01" }),
      task({ kind: "questions", step: 2, minutes: 90, answered: 30, correct: 27, date: "2026-01-02" }),
      task({ kind: "review", step: 3, minutes: 20, date: "2026-01-03" }),
      task({ kind: "questions", step: 4, minutes: 180, answered: 60, correct: 54, date: "2026-01-04" }),
    ]);
    expect(w).toEqual([]);
  });

  it("low-confidence step 1 is replaced by half-time review work", () => {
    const cat = [mod([bank("uw", 200)])];
    const w = remainingWork(cat, deriveState(cat, [], [{ readingId: "r1", step: 1, confidence: 2, answered: null, correct: null, date: "2026-01-01" }], []));
    expect(w[0].kind).toBe("read");
    expect(w[0].minutes).toBe(30);
  });

  describe("adequacy sized in minutes per allocated package", () => {
    // adequate2 = 60.6 min. uw costs 5.065 min a question, kaplan 4.0, and the uw bank is spent.
    const priced = (slug: string, questions: number, perQ: number): SourceOption => ({
      ...bank(slug, questions), minutesPerQuestion: perQ - 1.165, answerReviewPerQuestion: 1.165,
    });
    const cat = (): ModuleCatalog[] => [{
      readingId: "r1", topicId: "t1", topicOrder: 1, readingOrder: 1, examWeight: 0.1,
      options: { 1: [read("mm", 30.3)], 2: [priced("uw", 8, 5.065), { ...bank("kap", 500) }], 3: [read("mm", 10)], 4: [bank("kap", 500)] },
    }];
    const stated = [{ readingId: "r1", step: 2 as const, confidence: null, answered: 8, correct: 7, date: "2026-01-01" }];
    const stateOf = (tasks: HistoryTask[] = []) => deriveState(cat(), tasks, stated, []);

    it("one rebuild plans enough to pass, and recording it leaves no further top-up", () => {
      const q = remainingWork(cat(), stateOf()).filter((i) => i.step === 2 && i.kind === "questions");
      expect(q).toHaveLength(1);
      expect(q[0].packageId).toBe("p-kap");
      expect(q[0].questions).toBe(6);
      expect(q[0].extraReason).toBe("top-up-adequacy");

      const done = task({
        kind: "questions", step: 2, minutes: 18, answered: 6, correct: 6, packageSlug: "kap", date: "2026-01-02",
      });
      const st = stateOf([done]);
      expect(st.get("r1")!.s2.passed).toBe(true);
      expect(remainingWork(cat(), st).filter((i) => i.step === 2)).toEqual([]);
    });

    it("adequateQuestionCount: passed is capped by answered, otherwise answered plus what is still needed", () => {
      const m = cat()[0];
      const st = stateOf().get("r1")!;
      expect(adequacyNeeded(m, 2, st)).toBe(6);
      expect(adequateQuestionCount(m, 2, st)).toBe(14);
      const passed = stateOf([task({
        kind: "questions", step: 2, minutes: 18, answered: 6, correct: 6, packageSlug: "kap", date: "2026-01-02",
      })]).get("r1")!;
      expect(adequateQuestionCount(m, 2, passed)).toBe(12); // min(14 answered, ceil(60.6 / 5.065))
    });
  });
});

describe("step 1 parts", () => {
  const parts = [
    { part: "lecture", minutes: 272.17, resourceIds: ["lec"], label: "mm lecture" },
    { part: "eocq", minutes: 52.93, resourceIds: ["eocq"], label: "mm eocq" },
    { part: "seminar", minutes: 54.58, resourceIds: ["sem"], label: "mm seminar" },
  ];
  const total = parts.reduce((a, p) => a + p.minutes, 0);
  const pm = (): ModuleCatalog => ({
    ...mod([bank("uw", 200)]),
    options: { 1: [{ ...read("mm", total), parts }], 2: [bank("uw", 200)], 3: [read("mm", 20)], 4: [bank("uw", 200)] },
  });
  const s1 = (cat: ModuleCatalog[], tasks: HistoryTask[] = [], decls: any[] = []) =>
    remainingWork(cat, deriveState(cat, tasks, decls, [])).filter((i) => i.step === 1);

  it("emits one chained item per part, totals preserved", () => {
    const w = s1([pm()]);
    expect(w.map((i) => i.part)).toEqual(["lecture", "eocq", "seminar"]);
    expect(w.map((i) => i.id)).toEqual(["r1:s1:read:lecture", "r1:s1:read:eocq", "r1:s1:read:seminar"]);
    expect(w[1].after).toEqual([w[0].id]);
    expect(w[2].after).toEqual([w[1].id]);
    expect(w.reduce((a, i) => a + i.minutes, 0)).toBeCloseTo(total, 9);
  });
  it("step 2 waits for every part", () => {
    const cat = [pm()];
    const q = remainingWork(cat, deriveState(cat, [], [], [])).find((i) => i.step === 2)!;
    expect(q.after).toHaveLength(3);
  });
  it("recording two of three parts leaves only the third", () => {
    const w = s1([pm()], [
      task({ kind: "read", step: 1, part: "lecture", minutes: 272.17 }),
      task({ kind: "read", step: 1, part: "eocq", minutes: 52.93 }),
    ]);
    expect(w.map((i) => i.part)).toEqual(["seminar"]);
    expect(w[0].minutes).toBeCloseTo(54.58, 9);
    expect(w[0].after).toEqual([]);
  });
  it("low confidence halves each part", () => {
    const w = s1([pm()], [], [{ readingId: "r1", step: 1, confidence: 2, answered: null, correct: null, date: "2026-01-01" }]);
    expect(w.map((i) => i.minutes)).toEqual(parts.map((p) => expect.closeTo(p.minutes / 2, 9)));
  });
  it("a finished legacy single read task yields no parts", () => {
    expect(s1([pm()], [task({ kind: "read", step: 1, minutes: total })])).toEqual([]);
  });
  it("declared step 1 yields no parts", () => {
    expect(s1([pm()], [], [{ readingId: "r1", step: 1, confidence: 4, answered: null, correct: null, date: "2026-01-01" }])).toEqual([]);
  });
  it("a half credited legacy task fills parts in order and plans only the remainder", () => {
    const w = s1([pm()], [task({ kind: "read", step: 1, minutes: 300 })]);
    expect(w.map((i) => i.part)).toEqual(["eocq", "seminar"]);
    expect(w[0].minutes).toBeCloseTo(272.17 + 52.93 - 300, 9);
    expect(w[1].minutes).toBeCloseTo(54.58, 9);
    expect(w[0].after).toEqual([]);
  });
});
