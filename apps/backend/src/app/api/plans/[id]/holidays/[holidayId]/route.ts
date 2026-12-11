import { db } from "../../../../../../lib/db";
import { requireUser } from "../../../../../../lib/FUNC-auth";
import { generateHorizon } from "../../../../../../lib/FUNC-schedule";
import { todayIn } from "../../../../../../lib/FUNC-today";
import { patchHolidaySchema } from "../../../../../../lib/validation";

function idsFromUrl(req: Request): { planId: string; holidayId: string } {
  const segments = new URL(req.url).pathname.split("/");
  return { planId: segments[3]!, holidayId: segments[5]! }; // /api/plans/<id>/holidays/<holidayId>
}

export async function DELETE(req: Request): Promise<Response> {
  const auth = await requireUser(req);
  if (!auth) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { planId, holidayId } = idsFromUrl(req);
  const plan = await db.studyPlan.findUnique({ where: { id: planId } });
  if (!plan || plan.userId !== auth.userId) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  // deleteMany on the compound (id, planId) filter is naturally idempotent:
  // zero matching rows (already deleted, or belongs to a different plan) is
  // not an error, it just deletes nothing.
  await db.planHoliday.deleteMany({ where: { id: holidayId, planId } });

  return Response.json({ ok: true }, { status: 200 });
}

// Release or restore one holiday, then replan so the horizon shows the effect now.
export async function PATCH(req: Request): Promise<Response> {
  const auth = await requireUser(req);
  if (!auth) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { planId, holidayId } = idsFromUrl(req);
  const plan = await db.studyPlan.findUnique({ where: { id: planId } });
  if (!plan || plan.userId !== auth.userId) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const parsed = patchHolidaySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { count } = await db.planHoliday.updateMany({
    where: { id: holidayId, planId },
    data: { released: parsed.data.released, updatedAt: new Date() },
  });
  if (count === 0) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  try {
    await generateHorizon(planId, todayIn(plan.timeZone));
  } catch (err) {
    console.error(`holidays PATCH: could not replan plan ${planId}`, err);
  }

  return Response.json({ id: holidayId, released: parsed.data.released }, { status: 200 });
}
