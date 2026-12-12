/**
 * Bank file and fragment schema, plus the static rules the validator and the
 * composer share: roles, shapes, vars, length limits and slice ownership.
 */

import { z } from "zod";
import { FAMILIES, OPS, SHAPES, type Family, type Shape } from "./facts.ts";

export const ROLES = ["subject", "opener", "observation", "workAck", "insight", "suggestion", "closer", "callback"] as const;
export type Role = (typeof ROLES)[number];

export const CORE_ROLES: readonly Role[] = ["observation", "workAck", "insight"];
export const TIERS = ["milestone", "contextual", "filler"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_SCORE: Record<Tier, number> = { milestone: 2, contextual: 1, filler: 0 };
export const TONES = ["dry", "warm", "sharp", "gentle"] as const;
export type Tone = (typeof TONES)[number];

/** Opener forms: `question` feeds the question shape, `quote` (a bent famous line) feeds quote-riff. */
export const OPENER_FORMS = ["plain", "question", "quote"] as const;
export type OpenerForm = (typeof OPENER_FORMS)[number];

/** Rendered length cap per role, measured after a trial render with sample vars. */
export const LENGTH_LIMITS: Record<Role, number> = {
  subject: 60,
  opener: 110,
  observation: 120,
  workAck: 120,
  insight: 120,
  callback: 120,
  suggestion: 40,
  closer: 40,
};

/** Composed field caps. The composer enforces these; push body is the first 180 chars of opening + pressure. */
export const FIELD_LIMITS = { opening: 170, pressure: 200, close: 40, pushBody: 180 } as const;

/** Role layout per shape (subject is always its own field). */
export const SHAPE_LAYOUT: Record<Shape, { opening: Role[]; pressure: Role | null; close: Role }> = {
  "stat-callout": { opening: ["opener", "workAck"], pressure: "insight", close: "closer" },
  question: { opening: ["opener", "observation"], pressure: null, close: "suggestion" },
  "one-liner": { opening: ["opener"], pressure: null, close: "closer" },
  reflection: { opening: ["observation", "insight"], pressure: "workAck", close: "closer" },
  "micro-task": { opening: ["opener", "workAck"], pressure: null, close: "suggestion" },
  "quote-riff": { opening: ["opener", "insight"], pressure: "workAck", close: "closer" },
  "two-things": { opening: ["workAck"], pressure: "insight", close: "suggestion" },
  callback: { opening: ["callback", "workAck"], pressure: "insight", close: "closer" },
};
/** Fixed lead for two-things, prepended by the composer. */
export const TWO_THINGS_LEAD = "Two things.";

/** Shapes that place a role somewhere. Subject appears in every shape. */
export function shapesForRole(role: Role): Shape[] {
  if (role === "subject") return [...SHAPES];
  return SHAPES.filter((s) => {
    const l = SHAPE_LAYOUT[s];
    return l.opening.includes(role) || l.pressure === role || l.close === role;
  });
}

/** Shapes F7 may never use. */
export const F7_BANNED_SHAPES: readonly Shape[] = ["stat-callout"];

/**
 * A guard says the fragment's criteria must pin `fact` inside `allowed`
 * before the var may appear, so it never renders as zero, unknown or nonsense.
 * "absent" is not allowed unless listed, so a guard on an optional fact also
 * demands it be present.
 */
export type VarGuard = { fact: string; allowed: readonly string[]; hint: string };
export type VarDef = {
  sample: string;
  desc: string;
  /** Fact this var states; a fragment using it must list that fact in `mentions`. */
  mentions?: string;
  guard?: VarGuard;
};

const nonZero = (fact: string, values: string[]): VarGuard => ({
  fact,
  allowed: values,
  hint: `add {"fact":"${fact}","op":"gte","value":"${values[0]}"}`,
});

export const VARS = {
  daysToExam: { sample: "42", desc: "Days to the exam.", mentions: "horizon" },
  streak: { sample: "3", desc: "Missed days in a row.", mentions: "streak", guard: nonZero("streak", ["slip", "drifting", "serious", "crisis"]) },
  todayMinutes: { sample: "90", desc: "Minutes planned today." },
  taskCount: { sample: "4", desc: "Tasks on today's list." },
  n: { sample: "3", desc: "Tasks completed today." },
  coveragePercent: { sample: "63", desc: "Percent of LOS covered.", mentions: "coverage" },
  finishDate: { sample: "14 May", desc: "Projected finish date." },
  requeueCount: { sample: "2", desc: "Tasks rolling into tomorrow." },
  droppedCount: { sample: "2", desc: "Tasks dropped at this morning's regeneration.", guard: { fact: "slot", allowed: ["prescription"], hint: 'add {"fact":"slot","op":"eq","value":"prescription"}' } },
  firstTask: { sample: "Time Value of Money (practice)", desc: "Next task title." },
  offPlanCount: { sample: "3", desc: "Off-plan log entries today.", guard: { fact: "logging", allowed: ["off-plan"], hint: 'add {"fact":"logging","op":"eq","value":"off-plan"}' } },
  offPlanTopic: { sample: "Derivatives", desc: "First off-plan topic today.", guard: { fact: "logging", allowed: ["off-plan"], hint: 'add {"fact":"logging","op":"eq","value":"off-plan"}' } },
  restDays: { sample: "5", desc: "Length of the holiday block in play.", mentions: "holiday", guard: { fact: "holiday", allowed: ["starts-tomorrow", "mid-break", "last-day", "first-day-back"], hint: 'add {"fact":"holiday","op":"in","value":[...]} without "none"' } },
  dayOfBlock: { sample: "2", desc: "Day number inside the holiday block.", mentions: "holiday", guard: { fact: "holiday", allowed: ["mid-break", "last-day"], hint: 'add {"fact":"holiday","op":"in","value":["mid-break","last-day"]}' } },
  daysBehind: { sample: "4", desc: "Days of work outstanding.", mentions: "behind", guard: nonZero("behind", ["1-2", "3-6", "7+"]) },
  overdueList: { sample: "Ethics step 2 and FRA step 1", desc: "Overdue module steps as prose.", mentions: "behind", guard: nonZero("behind", ["1-2", "3-6", "7+"]) },
  readiness: { sample: "48", desc: "Percent of the plan passed.", mentions: "coverage" },
  readinessPlan: { sample: "55", desc: "Percent the plan wanted by today.", mentions: "coverage" },
  city: { sample: "Lisbon", desc: "The plan's city.", mentions: "hasCity", guard: { fact: "hasCity", allowed: ["true"], hint: 'add {"fact":"hasCity","op":"eq","value":true}' } },
  weekdayName: { sample: "Tuesday", desc: "Local weekday name.", mentions: "weekday" },
  slotTime: { sample: "half six", desc: "This send's local time in words." },
  earlierSlot: { sample: "this morning", desc: "When the earlier send went out, as a phrase.", guard: nonZero("sendIndex", ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]) },
  earlierSlotTime: { sample: "half six", desc: "Earlier send's time in words.", guard: nonZero("sendIndex", ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]) },
  tempC: { sample: "4", desc: "Today's max temperature, whole degrees C.", mentions: "temp", guard: { fact: "temp", allowed: ["freezing", "cold", "mild", "warm", "hot"], hint: 'add {"fact":"temp","op":"gte","value":"freezing"}' } },
  daylightHours: { sample: "8.5", desc: "Hours of daylight, one decimal.", mentions: "daylight", guard: { fact: "daylight", allowed: ["short", "mid", "long"], hint: 'add {"fact":"daylight","op":"gte","value":"short"}' } },
  minutesDone: { sample: "75", desc: "Minutes worked today.", mentions: "minutesDone", guard: nonZero("minutesDone", ["1-29", "30-59", "60-119", "120-239", "240+"]) },
  qToday: { sample: "24", desc: "Questions today.", mentions: "qToday", guard: nonZero("qToday", ["1-9", "10-29", "30-59", "60+"]) },
  accToday: { sample: "72", desc: "Accuracy today, percent.", mentions: "accToday", guard: nonZero("accToday", ["<60", "60-70", "70-80", "80+"]) },
  acc7d: { sample: "68", desc: "Accuracy over 7 days, percent.", mentions: "acc7d", guard: nonZero("acc7d", ["<60", "60-70", "70-80", "80+"]) },
  accDelta: { sample: "12", desc: "Points between today and the week, unsigned.", mentions: "accTrend", guard: { fact: "accTrend", allowed: ["dip", "lift"], hint: 'add {"fact":"accTrend","op":"in","value":["dip","lift"]} or eq one of them' } },
  reviewsDone: { sample: "2", desc: "Answer reviews done today.", mentions: "reviewsDone", guard: nonZero("reviewsDone", ["1-2", "3+"]) },
  reviewsOwed: { sample: "3", desc: "Answer reviews pending.", mentions: "reviewsOwed", guard: nonZero("reviewsOwed", ["1-2", "3+"]) },
  stepLabel: { sample: "practice questions", desc: "Label of today's main step.", mentions: "stepToday", guard: { fact: "stepToday", allowed: ["s1", "s2", "s3", "s4", "s5"], hint: 'add {"fact":"stepToday","op":"in","value":[...]} without "none"' } },
  stepsPassed: { sample: "2", desc: "Module steps passed today.", mentions: "stepPassedToday", guard: nonZero("stepPassedToday", ["1", "2+"]) },
  readingsDone: { sample: "1", desc: "Readings finished today.", mentions: "readingsDone", guard: nonZero("readingsDone", ["1", "2+"]) },
  weekPercent: { sample: "85", desc: "Week so far, percent of planned.", mentions: "weekRatio" },
  mockScore: { sample: "64", desc: "Latest mock score, percent.", mentions: "mockBand", guard: { fact: "mockBand", allowed: ["<60", "60-70", "70+"], hint: 'add {"fact":"mockAgo","op":"lte","value":"8+"}' } },
  mockDaysAgo: { sample: "3", desc: "Days since the latest mock.", mentions: "mockAgo", guard: { fact: "mockAgo", allowed: ["2-7", "8+"], hint: 'add {"fact":"mockAgo","op":"in","value":["2-7","8+"]}' } },
  postponed7d: { sample: "4", desc: "Tasks postponed in 7 days.", mentions: "postponed7d", guard: nonZero("postponed7d", ["1-2", "3-4", "5+"]) },
  activeStreak: { sample: "6", desc: "Study days in a row.", mentions: "activeStreak", guard: nonZero("activeStreak", ["1-2", "3-4", "5-9", "10+"]) },
} as const satisfies Record<string, VarDef>;

export type VarName = keyof typeof VARS;
export const ALLOWED_VARS = Object.keys(VARS) as VarName[];
/** `{name}` renders the email address today (FUNC-coach.ts), so it stays banned until a display name exists. */
export const BANNED_VARS: Readonly<Record<string, string>> = {
  name: "banned until a display name exists; today it renders the email address",
  stage: "raw code such as steps-1-2; write the stage into the copy and gate on the stage fact",
  extraReason: "raw code; gate on facts instead",
};

/** Uppercase words allowed despite the no-ALL-CAPS rule. */
export const ACRONYMS: readonly string[] = [
  "CFA", "LOS", "EOC", "FRA", "ESG", "CAPM", "NPV", "IRR", "ETF", "GDP", "PM", "AM", "UK", "US", "OK", "TV", "FX", "CPI", "EPS", "ROE", "WACC", "DCF",
];

export type SliceId = `s${"01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12"}`;
export type SliceDef = {
  owns: string;
  roles: readonly Role[];
  families: readonly Family[];
  /** Per role target count, or `total` when the slice owns all roles. */
  targets: Partial<Record<Role | "total" | "milestone", number>>;
  milestones?: boolean;
};

const F1_5: Family[] = ["F1", "F2", "F3", "F4", "F5"];
const ALL_ROLES: Role[] = [...ROLES];

export const SLICES: Record<SliceId, SliceDef> = {
  s01: { owns: "F1 subject, opener, closer", roles: ["subject", "opener", "closer"], families: ["F1"], targets: { subject: 40, opener: 40, closer: 24 } },
  s02: { owns: "F2 subject, opener, closer", roles: ["subject", "opener", "closer"], families: ["F2"], targets: { subject: 40, opener: 40, closer: 24 } },
  s03: { owns: "F3 subject, opener, closer", roles: ["subject", "opener", "closer"], families: ["F3"], targets: { subject: 60, opener: 60, closer: 30 } },
  s04: { owns: "F4 subject, opener, closer", roles: ["subject", "opener", "closer"], families: ["F4"], targets: { subject: 40, opener: 40, closer: 24 } },
  s05: { owns: "F5 subject, opener, closer", roles: ["subject", "opener", "closer"], families: ["F5"], targets: { subject: 40, opener: 40, closer: 24 } },
  s06: { owns: "F6 all roles incl. 150 cores", roles: ALL_ROLES, families: ["F6"], targets: { total: 254 }, milestones: true },
  s07: { owns: "F7 all roles, warm, 150 cores, 24 suggestions", roles: ALL_ROLES, families: ["F7"], targets: { total: 278 }, milestones: true },
  s08: { owns: "observation: city, time band, weekday, season, daylight, weather, temp", roles: ["observation"], families: F1_5, targets: { observation: 360 } },
  s09: { owns: "workAck: minutes, questions, accuracy, reviews, steps, readings, mocks", roles: ["workAck"], families: F1_5, targets: { workAck: 360 } },
  s10: { owns: "insight: 8 mind states, mock aftermath, confidence, streak records", roles: ["insight"], families: F1_5, targets: { insight: 360 } },
  s11: { owns: "suggestion: micro-tasks by step, state, time left", roles: ["suggestion"], families: F1_5, targets: { suggestion: 240 } },
  s12: { owns: "callback (120) and milestone one-shots (60)", roles: ALL_ROLES, families: F1_5, targets: { callback: 120, milestone: 60 }, milestones: true },
};
/** The worked example file uses slice "ex" and may hold any cell. */
export const EXAMPLE_SLICE = "ex";

const criterionSchema = z
  .object({
    fact: z.string().min(1),
    op: z.enum(OPS),
    value: z.union([z.string(), z.boolean(), z.array(z.string())]).optional(),
  })
  .strict();

const uniqueArray = <T extends z.ZodTypeAny>(item: T) =>
  z.array(item).min(1).refine((a) => new Set(a).size === a.length, { message: "repeated entry" });

export const fragmentSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9]+(\.[a-z0-9-]+)+\.\d{3}$/, "id must look like s09.ack.q-accuracy.017"),
    role: z.enum(ROLES),
    family: uniqueArray(z.enum(FAMILIES)),
    tier: z.enum(TIERS),
    weight: z.number().int().min(0).max(9),
    tone: uniqueArray(z.enum(TONES)),
    criteria: z.array(criterionSchema).default([]),
    mentions: z.array(z.string()).default([]),
    text: z.string().min(1),
    /** Opener only. Defaults to plain. */
    form: z.enum(OPENER_FORMS).optional(),
    /** Restricts the shapes this fragment may appear in; default every shape that places its role. */
    shapes: uniqueArray(z.enum(SHAPES)).optional(),
  })
  .strict();

export const bankFileSchema = z
  .object({
    slice: z.string().regex(/^(s(0[1-9]|1[0-2])|ex)$/, 'slice must be "s01".."s12" (or "ex" for the example)'),
    fragments: z.array(fragmentSchema).min(1),
  })
  .strict();

export type CriterionInput = z.infer<typeof criterionSchema>;
export type Fragment = z.infer<typeof fragmentSchema>;
export type BankFile = z.infer<typeof bankFileSchema>;
