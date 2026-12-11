import { MAX_HOURS } from "./hours";
import { WEEKDAYS, type AvailabilityPeriod, type Holiday, type WeeklyAvailability } from "./types";

export const MAX_PERIODS = 20;
export const MAX_NAME = 60;

const DAY_MS = 864e5;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar days are plain YYYY-MM-DD strings, so no time zone can shift one. */
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(toMs(iso) + n * DAY_MS).toISOString().slice(0, 10);
// Monday-first index, matching WEEKDAYS.
export const weekdayIndex = (iso: string) => (new Date(toMs(iso)).getUTCDay() + 6) % 7;

const clamp = (n: number) => Math.max(0, Math.min(MAX_HOURS, n));
const covers = (p: AvailabilityPeriod, iso: string) => p.start <= iso && iso <= p.end;
const isHoliday = (iso: string, holidays: Holiday[]) =>
  holidays.some((h) => !h.released && h.startDate.slice(0, 10) <= iso && iso <= h.endDate.slice(0, 10));

export function periodsCovering(iso: string, periods: AvailabilityPeriod[]): AvailabilityPeriod[] {
  return periods.filter((p) => covers(p, iso));
}

/** Base plus every covering delta, held to 0..12. Holidays are the caller's concern. */
export function hoursOn(iso: string, weekly: WeeklyAvailability, periods: AvailabilityPeriod[]): number {
  const day = WEEKDAYS[weekdayIndex(iso)];
  const sum = periodsCovering(iso, periods).reduce((acc, p) => acc + (p.delta[day] ?? 0), 0);
  return clamp((weekly[day] ?? 0) + sum);
}

export function newPeriod(todayIso: string): AvailabilityPeriod {
  return {
    id: crypto.randomUUID(),
    name: "",
    start: todayIso,
    end: addDays(todayIso, 13),
    delta: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 },
  };
}

/** First problem as a sentence, or null when the period can be saved. */
export function validatePeriod(p: AvailabilityPeriod): string | null {
  if (!p.name.trim()) return "Give this period a name.";
  if (p.name.length > MAX_NAME) return `Keep the name to ${MAX_NAME} characters.`;
  if (!ISO.test(p.start) || !ISO.test(p.end) || Number.isNaN(toMs(p.start)) || Number.isNaN(toMs(p.end))) {
    return "Pick a start date and an end date.";
  }
  if (p.end < p.start) return "The end date is before the start date, so this period covers no days.";
  for (const d of WEEKDAYS) {
    const v = p.delta[d];
    if (!Number.isFinite(v) || v < -MAX_HOURS || v > MAX_HOURS) return `Changes must stay within ${MAX_HOURS} hours either way.`;
    if (Math.round(v * 2) / 2 !== v) return "Changes move in half hour steps.";
  }
  return null;
}

export type DayBreakdown = {
  base: number;
  parts: Array<{ name: string; delta: number }>;
  holiday: boolean;
  total: number;
};

export function dayBreakdown(
  iso: string,
  weekly: WeeklyAvailability,
  periods: AvailabilityPeriod[],
  holidays: Holiday[],
): DayBreakdown {
  const day = WEEKDAYS[weekdayIndex(iso)];
  const base = weekly[day] ?? 0;
  if (isHoliday(iso, holidays)) return { base, parts: [], holiday: true, total: 0 };
  const parts = periodsCovering(iso, periods)
    .filter((p) => p.delta[day] !== 0)
    .map((p) => ({ name: p.name, delta: p.delta[day] }));
  return { base, parts, holiday: false, total: hoursOn(iso, weekly, periods) };
}

/** Hours from `fromIso` up to but not including `toIso` (the exam day). */
export function totals(
  fromIso: string,
  toIso: string,
  weekly: WeeklyAvailability,
  periods: AvailabilityPeriod[],
  holidays: Holiday[],
): { withPeriods: number; baseOnly: number } {
  let withPeriods = 0;
  let baseOnly = 0;
  for (let d = fromIso; d < toIso; d = addDays(d, 1)) {
    if (isHoliday(d, holidays)) continue;
    withPeriods += hoursOn(d, weekly, periods);
    baseOnly += weekly[WEEKDAYS[weekdayIndex(d)]] ?? 0;
  }
  return { withPeriods, baseOnly };
}

// Colour and letter come from list position, so A is always the first period.
export const PERIOD_COLORS = ["var(--step-1)", "var(--step-3)", "var(--gate)", "var(--step-4)"];
export const periodColor = (i: number) => PERIOD_COLORS[i % PERIOD_COLORS.length];
export const periodLetter = (i: number) => String.fromCharCode(65 + (i % 26));

const MINUS = "−";
const trim = (n: number) => String(+n.toFixed(1));
export const formatHours = trim;
/** Explicit sign so a zero change reads as no change, never as a missing value. */
export const formatSigned = (n: number) => (n > 0 ? `+${trim(n)}` : n < 0 ? `${MINUS}${trim(-n)}` : "0");
