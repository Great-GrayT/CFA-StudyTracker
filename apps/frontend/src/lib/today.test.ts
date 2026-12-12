import { test, expect } from "vitest";
import { examPhase, studyNextRows, reviewRows, minutesShort, kindLabel, daysLeft, sortCells, postponedLabel, zoneSuffix, paceHint } from "./today";
import type { Progress, StudyNextItem, StudyNextTask } from "./types";

const NOW = Date.parse("2026-11-15T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

const studyNext: StudyNextItem[] = [
  { losId: "a", status: "flagged", lastRatedAt: daysAgo(40), order: 3 },
  { losId: "b", status: "flagged", lastRatedAt: daysAgo(5), order: 1 },
  { losId: "c", status: "flagged", order: 7 },
  { losId: "d", status: "not-started", order: 0 },
  { losId: "e", status: "not-started", order: 2 },
  { losId: "f", status: "not-started", order: 4 },
];

const tasks: StudyNextTask[] = [
  { taskId: "t1", date: "2026-11-16", kind: "content-notes", step: 1, topicName: "Quant", readingNames: ["Rates"], estimatedMinutes: 45 },
  { taskId: "t2", date: "2026-11-16", kind: "questions", step: 2, topicName: "Quant", readingNames: ["Rates", "Returns"], estimatedMinutes: 60 },
  { taskId: "t3", date: "2026-11-17", kind: "mock", step: null, topicName: "", readingNames: [], estimatedMinutes: 120 },
];
const progressFixture = { studyNext: tasks, dueForReview: studyNext } as Progress;

test("exam phase", () => {
  expect(examPhase("2027-05-20", "2027-05-19")).toBe("before");
  expect(examPhase("2027-05-20", "2027-05-20")).toBe("exam-day");
  expect(examPhase("2027-05-20", "2027-05-21")).toBe("after");
});

test("exam phase reads a full instant as its calendar day", () => {
  expect(examPhase("2027-05-20T00:00:00.000Z", "2027-05-20")).toBe("exam-day");
});

test("study next rows keep plan order and read as topic, reading, step", () => {
  const rows = studyNextRows(progressFixture);
  expect(rows.map((r) => r.taskId)).toEqual(["t1", "t2", "t3"]);
  expect(rows[0]).toEqual({ taskId: "t1", date: "2026-11-16", title: "Quant · Rates", step: "step 1, reading", minutes: 45 });
  expect(rows[1].title).toBe("Quant · Rates and 1 more");
  const ar = studyNextRows({ ...progressFixture, studyNext: [{ ...progressFixture.studyNext[0]!, kind: "answer-review", step: 2 }] });
  expect(ar[0]!.step).toBe("step 2, answer review");
});

test("a task with no readings or step falls back to its kind", () => {
  const row = studyNextRows(progressFixture)[2];
  expect(row.title).toBe("Mock");
  expect(row.step).toBeNull();
});

test("study next honours a smaller limit and an empty list", () => {
  expect(studyNextRows(progressFixture, 2)).toHaveLength(2);
  expect(studyNextRows({ studyNext: [] } as unknown as Progress)).toEqual([]);
});

test("review rows derive each reason from status and last rating, capped at the limit", () => {
  const rows = reviewRows(progressFixture, 3, NOW);
  expect(rows.map((r) => r.reason)).toEqual(["stale", "weak", "flagged"]);
  expect(rows.map((r) => r.label)).toEqual(["Stale, rated 40d ago", "Weak, rated 5d ago", "Flagged"]);
  expect(reviewRows(progressFixture, 2, NOW)).toHaveLength(2);
  expect(reviewRows({ dueForReview: [] } as unknown as Progress)).toEqual([]);
});

test("minutes read the way the header sketches them", () => {
  expect(minutesShort(0)).toBe("0m");
  expect(minutesShort(40)).toBe("40m");
  expect(minutesShort(120)).toBe("2h");
  expect(minutesShort(130)).toBe("2h 10m");
});

test("task kinds read as words, unknown kinds pass through", () => {
  expect(kindLabel("content-notes")).toBe("Reading");
  expect(kindLabel("eocq")).toBe("Questions");
  expect(kindLabel("mock-review")).toBe("Mock review");
  expect(kindLabel("something-new")).toBe("Something new");
});

test("days left counts calendar days and never goes negative", () => {
  expect(daysLeft("2027-05-20", "2027-05-19")).toBe(1);
  expect(daysLeft("2027-05-20T00:00:00.000Z", "2026-11-15")).toBe(186);
  expect(daysLeft("2027-05-20", "2027-05-25")).toBe(0);
});

test("off-plan cells sit after planned ones, order kept otherwise", () => {
  const cells = [
    { id: "x", offPlan: true },
    { id: "a", offPlan: false },
    { id: "y", offPlan: true },
    { id: "b", offPlan: false },
  ];
  expect(sortCells(cells).map((c) => c.id)).toEqual(["a", "b", "x", "y"]);
});

test("a postponed cell names the day its work was first planned for", () => {
  expect(postponedLabel("2026-11-10")).toBe("Postponed from Tue 10 Nov");
});

test("the debrief time names the plan's zone only when the device is elsewhere", () => {
  const now = Date.parse("2026-11-15T12:00:00Z");
  expect(zoneSuffix("Europe/London", "Europe/London", now)).toBe("");
  expect(zoneSuffix("America/New_York", "Europe/London", now)).toBe(" EST");
  expect(zoneSuffix("UTC", "Asia/Tokyo", now)).toBe(" UTC");
});

test("paceHint names the speed-up per kind and stays quiet at normal pace", () => {
  expect(paceHint("content-video", 1.5)!.short).toBe("Watch at 1.5x");
  expect(paceHint("review", 1.5)!.short).toBe("Read at 1.5x");
  expect(paceHint("questions", 1.3)!.short).toBe("2.3 min a question");
  expect(paceHint("answer-review", 1.3)!.long).toMatch(/^Review the worked answers faster/);
  expect(paceHint("questions", 1)).toBeNull();
  expect(paceHint("questions", null)).toBeNull();
});

test("partLabel names a step 1 part, else falls back to the kind", async () => {
  const { partLabel } = await import("./today");
  expect(partLabel({ kind: "read", part: "lecture" })).toBe("Teaching video");
  expect(partLabel({ kind: "read", part: "eocq" })).toBe("End of chapter questions video");
  expect(partLabel({ kind: "read", part: "seminar" })).toBe("Seminar");
  expect(partLabel({ kind: "questions", part: null })).toBe("Questions");
});
