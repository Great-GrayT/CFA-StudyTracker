import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../../src/lib/db";
import { resetDb } from "../helpers/test-db";
import { registerUser, setupPlanWithCatalogue } from "../helpers/fixtures";
import { generateHorizon } from "../../src/lib/FUNC-schedule";
import { findStaleStep1Plans, isStaleStep1 } from "../../src/lib/FUNC-stale-step1";
import { replanStaleStep1 } from "../../src/lib/FUNC-sweep";

const TODAY = "2027-01-04";

async function setup() {
  const { planId } = await setupPlanWithCatalogue();
  const user = await registerUser();
  await db.studyPlan.update({ where: { id: planId }, data: { userId: user.id, timeZone: "UTC", weeklyAvailability: { mon: 12, tue: 12, wed: 12, thu: 12, fri: 12, sat: 12, sun: 12 } } });
  const unit = await db.packageUnit.findFirstOrThrow({ where: { readings: { some: {} } }, include: { readings: true }, orderBy: { order: "asc" } });
  for (const [kind, sec] of [["eocq", 1800], ["seminar", 1200]] as const) {
    await db.packageResource.create({ data: { editionId: unit.editionId, unitId: unit.id, ref: `x/${kind}`, kind, durationSeconds: sec, externalId: `x-${kind}` } });
  }
  await generateHorizon(planId, TODAY, { horizonDays: 90 });
  return { planId, readingId: unit.readings[0]!.readingId };
}
const legacy = (planId: string, readingId: string) =>
  db.planTask.updateMany({ where: { planId, step: 1, readingIds: { has: readingId } }, data: { part: null } });
const step1 = (planId: string, readingId: string) =>
  db.planTask.findMany({ where: { planId, step: 1, readingIds: { has: readingId } }, orderBy: [{ date: "asc" }, { order: "asc" }] });

describe("stale step 1 tasks", () => {
  beforeEach(async () => {
    await resetDb();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${TODAY}T09:00:00Z`));
  });
  afterEach(() => vi.useRealTimers());

  test("isStaleStep1 needs a pending, unworked, unfrozen future step 1 task with no part", () => {
    const base = { step: 1, part: null, status: "pending", frozen: false, date: new Date(`${TODAY}T00:00:00Z`), actualMinutes: null, logEntryId: null, timerStartedAt: null, readingIds: ["r"] };
    const parts = new Set(["r"]);
    const today = new Date(`${TODAY}T00:00:00Z`);
    expect(isStaleStep1(base, today, parts)).toBe(true);
    expect(isStaleStep1({ ...base, part: "lecture" }, today, parts)).toBe(false);
    expect(isStaleStep1({ ...base, status: "done" }, today, parts)).toBe(false);
    expect(isStaleStep1({ ...base, actualMinutes: 5 }, today, parts)).toBe(false);
    expect(isStaleStep1({ ...base, date: new Date("2027-01-03T00:00:00Z") }, today, parts)).toBe(false);
    expect(isStaleStep1({ ...base, step: 2 }, today, parts)).toBe(false);
    expect(isStaleStep1(base, today, new Set(["other"]))).toBe(false);
  });

  test("a plan with part tasks is not stale; one with pre-parts tasks is, until replanned", async () => {
    const { planId, readingId } = await setup();
    expect(await findStaleStep1Plans(new Date())).toEqual([]);

    await legacy(planId, readingId);
    expect(await findStaleStep1Plans(new Date())).toEqual([planId]);

    expect(await replanStaleStep1(new Date())).toBe(1);
    const rows = await step1(planId, readingId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.part !== null)).toBe(true);
    expect(await findStaleStep1Plans(new Date())).toEqual([]);
    expect(await replanStaleStep1(new Date())).toBe(0);
  });

  test("worked legacy tasks are not stale and are kept", async () => {
    const { planId, readingId } = await setup();
    await legacy(planId, readingId);
    const first = (await step1(planId, readingId))[0]!;
    await db.planTask.update({ where: { id: first.id }, data: { actualMinutes: 10 } });
    await db.planTask.updateMany({ where: { planId, id: { not: first.id }, step: 1, readingIds: { has: readingId } }, data: { part: "lecture" } });
    expect(await findStaleStep1Plans(new Date())).toEqual([]);
  });

  test("inactive plans are skipped", async () => {
    const { planId, readingId } = await setup();
    await legacy(planId, readingId);
    await db.studyPlan.update({ where: { id: planId }, data: { isActive: false } });
    expect(await findStaleStep1Plans(new Date())).toEqual([]);
  });
});
