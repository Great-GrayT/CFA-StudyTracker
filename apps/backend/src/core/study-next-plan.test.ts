import { test, expect } from "vitest";
import { nextPlanTasks, type NextTaskInput } from "./study-next-plan";

const readings = new Map([
  ["r1", { name: "Reading 1", topicName: "Quant" }],
  ["r2", { name: "Reading 2", topicName: "Quant" }],
  ["e1", { name: "Code of Ethics", topicName: "Ethics" }],
]);
const t = (id: string, date: string, order: number, over: Partial<NextTaskInput> = {}): NextTaskInput => ({
  id, date: new Date(`${date}T00:00:00Z`), order, kind: "content-notes", step: 1,
  readingIds: ["r1"], estimatedMinutes: 30, status: "pending", offPlan: false, ...over,
});

test("orders by date then order, only after today, pending and on-plan", () => {
  const out = nextPlanTasks(
    [
      t("late", "2026-12-14", 0),
      t("today", "2026-12-11", 0),
      t("b", "2026-12-12", 1),
      t("a", "2026-12-12", 0, { readingIds: ["r2"] }),
      t("done", "2026-12-12", 2, { status: "done" }),
      t("off", "2026-12-12", 3, { offPlan: true }),
    ],
    readings,
    "2026-12-11",
    5,
  );
  expect(out.map((x) => x.taskId)).toEqual(["a", "b", "late"]);
  expect(out[0]).toEqual({
    taskId: "a", date: "2026-12-12", kind: "content-notes", step: 1, part: null,
    topicName: "Quant", readingNames: ["Reading 2"], estimatedMinutes: 30,
  });
});

test("respects the limit and tolerates unknown readings", () => {
  const out = nextPlanTasks(
    [t("1", "2026-12-12", 0, { readingIds: ["zz"] }), t("2", "2026-12-12", 1), t("3", "2026-12-13", 0)],
    readings,
    "2026-12-11",
    2,
  );
  expect(out).toHaveLength(2);
  expect(out[0]).toMatchObject({ topicName: "", readingNames: [] });
});
