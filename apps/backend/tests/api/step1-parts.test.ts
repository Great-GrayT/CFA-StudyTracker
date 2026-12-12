import { beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../../src/lib/db";
import { resetDb } from "../helpers/test-db";
import { readJson } from "../helpers/request";
import { authedRequest, registerUser, setupPlanWithCatalogue } from "../helpers/fixtures";
import { GET as planParts } from "../../src/app/api/plans/[id]/step1-parts/route";
import { GET as levelParts } from "../../src/app/api/step1-parts/route";

async function setup() {
  const { planId } = await setupPlanWithCatalogue();
  const user = await registerUser();
  await db.studyPlan.update({ where: { id: planId }, data: { userId: user.id, timeZone: "UTC" } });
  const units = await db.packageUnit.findMany({
    where: { readings: { some: {} } }, include: { readings: true }, orderBy: { order: "asc" },
  });
  // First module gets all three types; the second has no seminar.
  const [a, b] = [units[0]!, units[1]!];
  for (const [u, kinds] of [[a, ["eocq", "seminar"]], [b, ["eocq"]]] as const) {
    for (const kind of kinds) {
      await db.packageResource.create({
        data: { editionId: u.editionId, unitId: u.id, ref: `x/${u.id}/${kind}`, kind, durationSeconds: 900, externalId: `x-${u.id}-${kind}` },
      });
    }
  }
  return { planId, user, a: a.readings[0]!.readingId, b: b.readings[0]!.readingId };
}
const names = (parts: Array<{ part: string }>) => parts.map((p) => p.part);

describe("step 1 parts routes", () => {
  beforeEach(async () => {
    await resetDb();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-04T09:00:00Z"));
  });

  test("plan route requires auth and hides another user's plan", async () => {
    const { planId } = await setup();
    const other = await registerUser();
    expect((await planParts(new Request(`http://localhost/api/plans/${planId}/step1-parts`))).status).toBe(401);
    expect((await planParts(authedRequest(other, `/api/plans/${planId}/step1-parts`))).status).toBe(404);
  });

  test("plan route lists parts per module; a module without a seminar lists only its parts", async () => {
    const { planId, user, a, b } = await setup();
    const body = await readJson(await planParts(authedRequest(user, `/api/plans/${planId}/step1-parts`)));
    expect(names(body.modules[a])).toEqual(["lecture", "eocq", "seminar"]);
    expect(names(body.modules[b])).toEqual(["lecture", "eocq"]);
    expect(body.modules[a][0]).toEqual({ part: "lecture", minutes: expect.any(Number) });
    const pkg = await db.studyPackage.findUniqueOrThrow({ where: { slug: "test-schedule-catalogue" } });
    expect(body.packages[a]).toEqual({ id: pkg.id, name: pkg.name });
  });

  test("level route requires auth and levelId", async () => {
    const user = await registerUser();
    expect((await levelParts(new Request("http://localhost/api/step1-parts?levelId=II"))).status).toBe(401);
    expect((await levelParts(authedRequest(user, "/api/step1-parts"))).status).toBe(400);
  });

  test("level route lists parts from the default step 1 package", async () => {
    const user = await registerUser();
    await setup();
    const pkg = await db.studyPackage.update({ where: { slug: "test-schedule-catalogue" }, data: { slug: "mm-l2" } });
    const body = await readJson(await levelParts(authedRequest(user, "/api/step1-parts?levelId=II")));
    expect(Object.values(body.packages)[0]).toEqual({ id: pkg.id, name: pkg.name });
    const lists = Object.values(body.modules) as Array<Array<{ part: string; minutes: number }>>;
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.some((l) => names(l).join() === "lecture,eocq,seminar")).toBe(true);
    expect(lists.some((l) => names(l).join() === "lecture,eocq")).toBe(true);
  });
});
