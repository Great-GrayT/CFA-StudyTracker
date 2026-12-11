// Pure date-range overlay on the base weekly hours. No DB, no HTTP.
import { z } from "zod";

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const MAX_DAY_HOURS = 12;
export const MAX_PERIODS = 20;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "bad date");
const delta = z.number().min(-MAX_DAY_HOURS).max(MAX_DAY_HOURS).refine((n) => Number.isInteger(n * 2), "multiple of 0.5");

export const availabilityPeriodSchema = z
  .object({
    id: z.string().min(1).max(40),
    name: z.string().trim().min(1).max(60),
    start: isoDate,
    end: isoDate,
    delta: z.object({ mon: delta, tue: delta, wed: delta, thu: delta, fri: delta, sat: delta, sun: delta }),
  })
  .refine((p) => p.end >= p.start, { message: "end must be on or after start", path: ["end"] });

export const availabilityPeriodsSchema = z.array(availabilityPeriodSchema).max(MAX_PERIODS);

export type AvailabilityPeriod = z.infer<typeof availabilityPeriodSchema>;

/** Tolerant read of the stored JSON: anything invalid means no periods, never a throw. */
export function parsePeriods(json: unknown): AvailabilityPeriod[] {
  const r = availabilityPeriodsSchema.safeParse(json);
  return r.success ? r.data : [];
}

/** Base weekday hours plus the deltas of every period covering the date, clamped to [0, 12]. ISO strings compare lexically. */
export function hoursOn(dateIso: string, weekly: Record<string, number>, periods: AvailabilityPeriod[]): number {
  const key = WEEKDAYS[new Date(`${dateIso}T00:00:00Z`).getUTCDay()]!;
  let h = Math.max(0, Number(weekly?.[key] ?? 0) || 0);
  for (const p of periods) if (dateIso >= p.start && dateIso <= p.end) h += p.delta[key];
  return Math.min(MAX_DAY_HOURS, Math.max(0, h));
}
