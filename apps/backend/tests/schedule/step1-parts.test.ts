import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../../src/lib/db";
import { resetDb } from "../helpers/test-db";
import { authedRequest, registerUser, setupPlanWithCatalogue } from "../helpers/fixtures";
import { generateHorizon } from "../../src/lib/FUNC-schedule";
import { POST as session } from "../../src/app/api/plans/[id]/sessions/route";
import { POST as declare } from "../../src/app/api/plans/[id]/declarations/route";

const TODAY = "2027-01-04";

async function setup() {
  const { planId } = await setupPlanWithCatalogue();
  const user = await registerUser();
  await db.studyPlan.update({ where: { id: planId }, data: { userId: user.id, timeZone: "UTC", weeklyAvailability: { mon: 12, tue: 12, wed: 12, thu: 12, fri: 12, sat: 12, sun: 12 } } });
  const unit = await db.packageUnit.findFirstOrThrow({
    where: { readings: { some: {} } }, include: { readings: true }, orderBy: { order: "asc" },
  });
  for (const [kind, sec] of [["eocq", 1800], ["seminar", 1200]] as const) {
    await db.packageResource.create({
      data: { editionId: unit.editionId, unitId: unit.id, ref: `x/${kind}`, kind, durationSeconds: sec, externalId: `x-${kind}` },
    });
  }
  return { planId, user, readingId: unit.readings[0]!.readingId };
}
// A part can be cut into several day pieces, so tests look at one row per part.
const parts = async (planId: string, readingId: string) => {
  const rows = await db.planTask.findMany({ where: { planId, step: 1, readingIds: { has: readingId } }, orderBy: [{ date: "asc" }, { order: "asc" }] });
  return rows.filter((t, i) => rows.findIndex((x) => x.part === t.part) === i);
};
const allRows = (planId: string, readingId: string) =>
  db.planTask.findMany({ where: { planId, step: 1, readingIds: { has: readingId } } });

describe("step 1 parts persist", () => {
  beforeEach(async () => {
    await resetDb();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${TODAY}T09:00:00Z`));
  });
  afterEach(() => vi.useRealTimers());

  test("one task per part in order, and a recorded part is stable across a replan", async () => {
    const { planId, readingId } = await setup();
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    const first = await parts(planId, readingId);
    expect(first.map((t) => t.part)).toEqual(["lecture", "eocq", "seminar"]);
    const sum = (await allRows(planId, readingId)).reduce((a, t) => a + (t.workMinutes ?? 0), 0);
    expect(sum).toBeGreaterThan(0);

    await db.planTask.update({ where: { id: first[0]!.id }, data: { status: "done", actualMinutes: first[0]!.estimatedMinutes } });
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    const again = await parts(planId, readingId);
    expect(again.map((t) => [t.part, t.status])).toEqual([["lecture", "done"], ["eocq", "pending"], ["seminar", "pending"]]);
    expect(again[0]!.id).toBe(first[0]!.id);
  });

  test("a stated step 1 with parts credits only those parts", async () => {
    const { planId, user, readingId } = await setup();
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    const res = await declare(authedRequest(user, `/api/plans/${planId}/declarations`, {
      items: [{ readingId, step: 1, confidence: 4, parts: ["lecture"] }],
    }));
    expect(res.status).toBe(201);
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    expect((await parts(planId, readingId)).map((t) => t.part)).toEqual(["eocq", "seminar"]);
  });

  test("a manual record of a due part settles that part's task", async () => {
    const { planId, user, readingId } = await setup();
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    await db.lOS.create({ data: { readingId, text: "o", order: 1 } });
    const due = (await parts(planId, readingId))[0]!;
    const res = await session(authedRequest(user, `/api/plans/${planId}/sessions`, {
      readingId, kind: "content-video", minutes: 60, confidence: 4, part: "lecture", date: TODAY,
    }));
    expect(res.status).toBe(201);
    const row = await db.planTask.findUniqueOrThrow({ where: { id: due.id } });
    expect([row.part, row.status]).toEqual(["lecture", "done"]);
  });

  test("a manual record of a part with no due task is logged off plan with the part, and not replanned", async () => {
    const { planId, user, readingId } = await setup();
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    await db.lOS.create({ data: { readingId, text: "o", order: 1 } });
    const res = await session(authedRequest(user, `/api/plans/${planId}/sessions`, {
      readingId, kind: "content-video", minutes: 20, confidence: 4, part: "seminar", date: TODAY,
    }));
    expect(res.status).toBe(201);
    const off = await db.planTask.findFirstOrThrow({ where: { planId, insertedBecause: "off-plan" } });
    expect(off.part).toBe("seminar");
    await generateHorizon(planId, TODAY, { horizonDays: 90 });
    const pending = (await parts(planId, readingId)).filter((t) => t.status === "pending").map((t) => t.part);
    expect(pending).not.toContain("seminar");
  });
});
