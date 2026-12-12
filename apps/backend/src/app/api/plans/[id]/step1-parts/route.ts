import { db } from "../../../../../lib/db";
import { requireUser } from "../../../../../lib/FUNC-auth";
import { todayIn } from "../../../../../lib/FUNC-today";
import { generateHorizon } from "../../../../../lib/FUNC-schedule";

function planIdFromUrl(req: Request): string {
  return new URL(req.url).pathname.split("/")[3]!; // /api/plans/<id>/step1-parts
}

/**
 * The step 1 resource types each module offers from the plan's step 1 package, in study order, so
 * the record sheet and the onboarding forms can name what was watched. Modules whose package is
 * not split by type (text only) are left out.
 */
export async function GET(req: Request): Promise<Response> {
  const auth = await requireUser(req);
  if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const planId = planIdFromUrl(req);
  const plan = await db.studyPlan.findUnique({ where: { id: planId } });
  if (!plan || plan.userId !== auth.userId) return Response.json({ error: "Not found" }, { status: 404 });

  const hz = await generateHorizon(planId, todayIn(plan.timeZone), { dryRun: true });
  const modules: Record<string, Array<{ part: string; minutes: number }>> = {};
  const owner: Record<string, string> = {};
  for (const m of hz.catalog) {
    const parts = m.options[1][0]?.parts;
    if (parts?.length) {
      modules[m.readingId] = parts.map((p) => ({ part: p.part, minutes: Math.round(p.minutes * 10) / 10 }));
      owner[m.readingId] = m.options[1][0]!.packageId;
    }
  }
  // Which package the parts come from, so the record sheet can point its package at it.
  const names = new Map((await db.studyPackage.findMany({ where: { id: { in: [...new Set(Object.values(owner))] } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const packages = Object.fromEntries(Object.entries(owner).map(([r, id]) => [r, { id, name: names.get(id) ?? "Package" }]));
  return Response.json({ modules, packages });
}
