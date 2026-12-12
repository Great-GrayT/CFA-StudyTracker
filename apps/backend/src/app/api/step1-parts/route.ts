import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/FUNC-auth";
import { buildCatalog } from "../../../core/steps/catalog";
import { DEFAULT_STEP_PRIORITY, resolvePriority } from "../../../lib/FUNC-schedule";

/**
 * Step 1 resource types per module for a level, from the default step 1 package, for the
 * onboarding screen where no plan exists yet. A plan's own list is /api/plans/:id/step1-parts.
 */
export async function GET(req: Request): Promise<Response> {
  const auth = await requireUser(req);
  if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const levelId = new URL(req.url).searchParams.get("levelId");
  if (!levelId) return Response.json({ error: "levelId is required" }, { status: 400 });

  const slugs = DEFAULT_STEP_PRIORITY[1];
  const pkgs = await db.studyPackage.findMany({ where: { slug: { in: slugs }, userId: null } });
  const slugOf = new Map(pkgs.map((p) => [p.id, p.slug!]));
  const readings = await db.reading.findMany({ where: { topic: { levelId } }, include: { topic: true } });
  const unitRows = await db.packageUnit.findMany({
    where: { edition: { levelId, packageId: { in: [...slugOf.keys()] } } },
    select: {
      id: true, notesPageCount: true, edition: { select: { packageId: true } },
      readings: { select: { readingId: true } },
      resources: { select: { id: true, unitId: true, kind: true, durationSeconds: true, questionCount: true, wordCount: true } },
    },
  });
  const planSlugs = [...slugOf.values()];
  const catalog = buildCatalog({
    readings: readings.map((r) => ({
      id: r.id, topicId: r.topicId, order: r.order, topicOrder: r.topic.order,
      examWeightMin: r.topic.examWeightMin, examWeightMax: r.topic.examWeightMax,
    })),
    units: unitRows.map((u) => ({
      id: u.id, packageSlug: slugOf.get(u.edition.packageId)!, packageId: u.edition.packageId,
      notesPageCount: u.notesPageCount, readingIds: u.readings.map((x) => x.readingId),
    })),
    resources: unitRows.flatMap((u) => u.resources),
    planPackageSlugs: planSlugs, priority: resolvePriority(null, planSlugs), lesHours: 200,
  });
  const modules: Record<string, Array<{ part: string; minutes: number }>> = {};
  const owner: Record<string, string> = {};
  for (const m of catalog) {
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
