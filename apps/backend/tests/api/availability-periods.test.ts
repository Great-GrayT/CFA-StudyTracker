import { beforeEach, describe, test, expect } from "vitest";
import { db } from "../../src/lib/db";
import { resetDb } from "../helpers/test-db";
import { registerUser, setupPlanWithCatalogue } from "../helpers/fixtures";
import { PATCH as PATCH_PLAN } from "../../src/app/api/plans/[id]/route";
import { GET as GET_SETTINGS } from "../../src/app/api/settings/route";

function patch(planId: string, token: string, body: unknown): Request {
  return new Request(`http://localhost/api/plans/${planId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function ownedPlan(): Promise<{ planId: string; token: string }> {
  const { planId } = await setupPlanWithCatalogue();
  const plan = await db.studyPlan.findUniqueOrThrow({ where: { id: planId } });
  const user = await registerUser();
  await db.studyPlan.update({ where: { id: planId }, data: { userId: user.id, isActive: true } });
  await db.studyPlan.updateMany({ where: { userId: plan.userId, id: { not: planId } }, data: { isActive: false } });
  return { planId, token: user.token };
}

const flat = (n: number) => ({ mon: n, tue: n, wed: n, thu: n, fri: n, sat: n, sun: n });
const period = (over: Record<string, unknown> = {}) => ({
  id: "p1", name: "Study leave", start: "2026-01-01", end: "2099-12-31", delta: flat(3), ...over,
});

describe("availability periods over the API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("a +3h period persists, is returned, and raises planned minutes", async () => {
    const { planId, token } = await ownedPlan();
    const planned = async () =>
      (await db.planTask.findMany({ where: { planId } })).reduce((a, t) => a + t.estimatedMinutes, 0);
    await PATCH_PLAN(patch(planId, token, { weeklyAvailability: flat(1) }));
    const before = await planned();

    const res = await PATCH_PLAN(patch(planId, token, { availabilityPeriods: [period()] }));
    expect(res.status).toBe(200);
    expect((await res.json()).availabilityPeriods).toHaveLength(1);
    expect(await planned()).toBeGreaterThan(before);

    const settings = await (await GET_SETTINGS(new Request("http://localhost/api/settings", {
      headers: { Authorization: `Bearer ${token}` },
    }))).json();
    expect(settings.plan.availabilityPeriods[0].name).toBe("Study leave");
  });

  test("an empty list clears the column and reads back as []", async () => {
    const { planId, token } = await ownedPlan();
    await PATCH_PLAN(patch(planId, token, { availabilityPeriods: [period()] }));
    const res = await PATCH_PLAN(patch(planId, token, { availabilityPeriods: [] }));
    expect((await res.json()).availabilityPeriods).toEqual([]);
    expect((await db.studyPlan.findUniqueOrThrow({ where: { id: planId } })).availabilityPeriods).toBeNull();
  });

  test.each([
    ["end before start", period({ start: "2026-02-02", end: "2026-02-01" })],
    ["delta above 12", period({ delta: { ...flat(0), mon: 13 } })],
    ["delta not a half step", period({ delta: { ...flat(0), mon: 0.3 } })],
    ["blank name", period({ name: "  " })],
  ])("rejects %s with 400 and writes nothing", async (_n, bad) => {
    const { planId, token } = await ownedPlan();
    const res = await PATCH_PLAN(patch(planId, token, { availabilityPeriods: [bad] }));
    expect(res.status).toBe(400);
    expect((await db.studyPlan.findUniqueOrThrow({ where: { id: planId } })).availabilityPeriods).toBeNull();
  });

  test("more than 20 periods is rejected", async () => {
    const { planId, token } = await ownedPlan();
    const many = Array.from({ length: 21 }, (_, i) => period({ id: `p${i}` }));
    expect((await PATCH_PLAN(patch(planId, token, { availabilityPeriods: many }))).status).toBe(400);
  });
});
