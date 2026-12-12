import { db } from "./db";
import { generateHorizon } from "./FUNC-schedule";
import { todayIn } from "./FUNC-today";
import { isStaleStep1 } from "../core/steps/stale";

export { isStaleStep1 };

/**
 * Active plans holding a stale step 1 task. One indexed query finds candidate tasks; only plans
 * that have some pay for a dry run to learn which modules now have parts.
 */
export async function findStaleStep1Plans(now: Date): Promise<string[]> {
  const candidates = await db.planTask.findMany({
    where: {
      step: 1, part: null, status: "pending", frozen: false, actualMinutes: null, logEntryId: null, timerStartedAt: null,
      plan: { isActive: true },
    },
    select: { planId: true, date: true, readingIds: true, step: true, part: true, status: true, frozen: true, actualMinutes: true, logEntryId: true, timerStartedAt: true },
  });
  const byPlan = new Map<string, typeof candidates>();
  for (const c of candidates) byPlan.set(c.planId, [...(byPlan.get(c.planId) ?? []), c]);

  const stale: string[] = [];
  for (const [planId, tasks] of byPlan) {
    const plan = await db.studyPlan.findUnique({ where: { id: planId }, select: { timeZone: true } });
    if (!plan) continue;
    const today = todayIn(plan.timeZone);
    const hz = await generateHorizon(planId, today, { dryRun: true });
    const withParts = new Set(hz.catalog.filter((m) => m.options[1][0]?.parts?.length).map((m) => m.readingId));
    const todayDate = new Date(`${today}T00:00:00Z`);
    if (tasks.some((t) => isStaleStep1(t, todayDate, withParts))) stale.push(planId);
  }
  return stale;
}
