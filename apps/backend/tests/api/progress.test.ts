import { beforeEach, test, expect } from "vitest";
import { resetDb } from "../helpers/test-db";
import { readJson } from "../helpers/request";
import { db } from "../../src/lib/db";
import { GET } from "../../src/app/api/progress/route";
import { POST as PACKAGES_POST } from "../../src/app/api/plans/[id]/packages/route";
import {
  authedRequest,
  createLog,
  setupUserWithPlan,
  setupUserWithTwoTopics,
  anyPresetPackage,
  ensureLevel,
  daysAgo,
  isoDate,
  fullWeek,
  minimalWeek,
  nineHoursPerWeek,
  tomorrow,
  yesterday,
} from "../helpers/fixtures";

beforeEach(async () => {
  await resetDb();
  await ensureLevel("I");
});

test("logging the same LOS twice counts as one covered LOS in the coverage percentage", async () => {
  const { user, plan, losId } = await setupUserWithPlan({ totalLos: 2 }); // both LOS in one topic, so flat and weighted agree here
  await createLog(user, { planId: plan.id, losId, confidence: 2, questionsAnswered: 0 });
  await createLog(user, { planId: plan.id, losId, confidence: 4, questionsAnswered: 0 });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.coveragePercent).toBe(50);
});

test("coverage is weighted by topic exam weight, not a flat LOS count", async () => {
  // two topics: one weighted 10, one weighted 90, one LOS each; covering only the heavy topic's LOS
  const { user, plan, heavyLosId } = await setupUserWithTwoTopics({ lightWeight: 10, heavyWeight: 90 });
  await createLog(user, { planId: plan.id, losId: heavyLosId, confidence: 4, questionsAnswered: 0 });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.coveragePercent).toBe(90); // not 50, which a flat count would give
});

test("a LOS with low question-bank accuracy is flagged for review even at high confidence", async () => {
  const { user, plan, losId } = await setupUserWithPlan();
  await createLog(user, { planId: plan.id, losId, confidence: 5, questionsAnswered: 5, questionsCorrect: 1 });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.dueForReview[0]).toEqual(expect.objectContaining({ losId, status: "flagged" }));
  expect(body.studyNext).toEqual([]); // a flagged outcome is never planned work
});

test("studyNext is the plan's next pending tasks in plan order, after today", async () => {
  const { user, plan, losId } = await setupUserWithPlan();
  await createLog(user, { planId: plan.id, losId, confidence: 5, questionsAnswered: 5, questionsCorrect: 1 });
  const reading = await db.reading.findFirstOrThrow({ where: { los: { some: { id: losId } } } });
  const day = (n: number) => new Date(Date.UTC(2030, 0, n));
  const mk = (date: Date, order: number, extra: Record<string, unknown> = {}) =>
    db.planTask.create({
      data: { planId: plan.id, date, order, kind: "content-notes", estimatedMinutes: 30, readingIds: [reading.id], step: 1, ...extra },
    });
  await mk(day(3), 0);
  await mk(day(2), 1);
  await mk(day(2), 0);
  await mk(day(2), 2, { status: "done" });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.studyNext.map((t: any) => [t.date, t.readingNames[0]])).toEqual([
    ["2030-01-02", reading.name],
    ["2030-01-02", reading.name],
    ["2030-01-03", reading.name],
  ]);
  expect(body.studyNext[0]).toEqual(expect.objectContaining({ kind: "content-notes", step: 1, estimatedMinutes: 30 }));
  expect(body.dueForReview.map((l: any) => l.losId)).toEqual([losId]);
});

test("today's actual progress splits into newCoverage and reviewWork", async () => {
  const { user, plan, losId: losA } = await setupUserWithPlan({ totalLos: 2 });
  await createLog(user, { planId: plan.id, losId: losA, confidence: 2, questionsAnswered: 0 }); // first-ever: new coverage
  await createLog(user, { planId: plan.id, losId: losA, confidence: 2, questionsAnswered: 0 }); // re-study of a flagged LOS: review work
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.today.newCoverage).toBe(1);
  expect(body.today.reviewWork).toBe(1);
});

test("paceRealistic is false when the remaining LOS can't plausibly fit in the remaining time", async () => {
  const { user, plan } = await setupUserWithPlan({ examDate: tomorrow, weeklyAvailability: minimalWeek });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).paceRealistic).toBe(false);
});

// Regresses a bug where paceRealistic's "required daily hours" was derived
// from a rate recomputed from TODAY's live remaining backlog/remaining
// hours, which cancels out algebraically (x/(x/y) = y) and so can never
// flag a plan whose remaining window alone has any nonzero hours in it, no
// matter how large the backlog actually is. Here the plan's original pace
// (50 LOS over ~62 modest hours across 60+ days) was entirely reasonable,
// but none of it got used - only today+tomorrow (~2 modest hours) are left,
// so the live-rate formula would wrongly read "realistic" (its own tiny
// live window always looks fine to itself) while the fixed original-pace
// rate correctly shows the backlog can't be crammed into what's left.
test("paceRealistic is false for a long-running plan whose backlog can't be caught up in what's left, even though today's own tiny remaining window looks fine in isolation", async () => {
  const { user, plan } = await setupUserWithPlan({
    totalLos: 50,
    startDate: isoDate(daysAgo(60)),
    examDate: tomorrow,
    weeklyAvailability: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 },
  });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).paceRealistic).toBe(false);
});

test("diversityNudges includes a LOS drilled 20+ times from one questions-role package at mid confidence", async () => {
  const { user, plan, losId } = await setupUserWithPlan();
  const pkg = await anyPresetPackage(); // e.g. UWorld
  await PACKAGES_POST(authedRequest(user, `/api/plans/${plan.id}/packages`, { packageId: pkg.id, roles: ["questions"] }));
  await createLog(user, { planId: plan.id, losId, packageId: pkg.id, confidence: 3, questionsAnswered: 25, questionsCorrect: 20 });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).diversityNudges).toContain(losId);
});

test("recommendedSplit reflects the plan's remaining weekly hours at the default 1:2 ratio", async () => {
  const { user, plan } = await setupUserWithPlan({ weeklyAvailability: nineHoursPerWeek });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.recommendedSplit).toEqual({ contentHours: 3, practiceHours: 6 });
});

test("a plan with an exam date in the past returns today's target as 0, not an error", async () => {
  const { user, plan } = await setupUserWithPlan({ examDate: "2020-01-01" });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect(res.status).toBe(200);
  expect((await readJson(res)).today.targetCumulative).toBe(0);
});

test("today's view is live; a past day's view reads the stored ProgressSnapshot", async () => {
  const { user, plan } = await setupUserWithPlan();
  await db.progressSnapshot.create({ data: { planId: plan.id, date: yesterday, targetCumulative: 3, actualCumulative: 1 } });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  const body = await readJson(res);
  expect(body.history).toContainEqual(expect.objectContaining({ targetCumulative: 3, actualCumulative: 1 }));
});

test("missedDays is empty when every planned day in the trailing week has a log", async () => {
  // Backdated startDate: the trailing-week window is clipped to
  // plan.startDate, so a plan that only started today would otherwise have
  // no valid window to report "every day has a log" against at all.
  const { user, plan, losId } = await setupUserWithPlan({
    weeklyAvailability: fullWeek,
    startDate: isoDate(daysAgo(10)),
  });
  for (let i = 0; i < 7; i++) {
    await createLog(user, { planId: plan.id, losId, confidence: 3, questionsAnswered: 0, date: daysAgo(i) });
  }
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).missedDays).toEqual([]);
});

test("missedDays includes a planned day in the trailing week that has no log", async () => {
  // Backdated startDate, same reason as the test above.
  const { user, plan, losId } = await setupUserWithPlan({
    weeklyAvailability: fullWeek,
    startDate: isoDate(daysAgo(10)),
  });
  // log every day except three days ago
  for (let i = 0; i < 7; i++) {
    if (i === 3) continue;
    await createLog(user, { planId: plan.id, losId, confidence: 3, questionsAnswered: 0, date: daysAgo(i) });
  }
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).missedDays).toContain(isoDate(daysAgo(3)));
});

// Regresses the startDate-clipping bug: a plan created today has no
// missed days yet, since it didn't exist on any of the trailing week's
// earlier dates - even though fullWeek has every weekday planned and
// nothing has been logged.
test("missedDays never reports a day from before the plan's own startDate", async () => {
  const { user, plan } = await setupUserWithPlan({ weeklyAvailability: fullWeek });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).missedDays).toEqual([]);
});

// Regresses the "forever post-exam" bug: once the exam date has passed,
// missedDays must report nothing further for that plan, even though the
// plan's own template would otherwise call yesterday a miss.
test("missedDays is empty once the plan's exam date has already passed", async () => {
  const { user, plan } = await setupUserWithPlan({
    weeklyAvailability: fullWeek,
    startDate: isoDate(daysAgo(10)),
    examDate: isoDate(daysAgo(1)),
  });
  const res = await GET(authedRequest(user, `/api/progress?planId=${plan.id}`));
  expect((await readJson(res)).missedDays).toEqual([]);
});

test("returns 403 for a planId that isn't the caller's own plan", async () => {
  const { plan } = await setupUserWithPlan();
  const { user: otherUser } = await setupUserWithPlan();
  const res = await GET(authedRequest(otherUser, `/api/progress?planId=${plan.id}`));
  expect(res.status).toBe(403);
});
