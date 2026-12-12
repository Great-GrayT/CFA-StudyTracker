/**
 * Fact catalogue for the coach fragment bank, as data.
 *
 * Fragments only ever test these buckets, never raw numbers (raw numbers reach
 * copy through vars, see schema.ts). The selector, the validator and the writer
 * brief all read this one table, so a bucket renamed here is renamed everywhere.
 */

import { ALL_KEYS, type DialogueKey } from "../lines/types.ts";

/** `enum`: unordered. `ordinal`: `values` is in order, so gte/lte apply. `set`: several values at once. */
export type FactKind = "enum" | "ordinal" | "bool" | "set";

export type FactDef = {
  name: string;
  kind: FactKind;
  /** Buckets. For `ordinal` the array order is the comparison order. Bools use "false", "true". */
  values: readonly string[];
  /** May be missing from a vector (unknown); only these accept `op: "absent"`. */
  optional?: boolean;
  /** May appear in a fragment's `mentions` (and so in `said.<fact>`). */
  mentionable: boolean;
  desc: string;
};

export const SHAPES = [
  "stat-callout",
  "question",
  "one-liner",
  "reflection",
  "micro-task",
  "quote-riff",
  "two-things",
  "callback",
] as const;
export type Shape = (typeof SHAPES)[number];

export const FAMILIES = ["F1", "F2", "F3", "F4", "F5", "F6", "F7"] as const;
export type Family = (typeof FAMILIES)[number];

/** Spec "Mapping": every DialogueKey belongs to exactly one family. */
export const FAMILY_KEYS: Record<Family, readonly DialogueKey[]> = {
  F1: ["P_NORMAL", "P_LIGHT", "P_HEAVY", "P_STAGE_REVIEW", "P_STAGE_MOCK"],
  F2: [
    "P_SLIP", "P_DRIFT", "P_SERIOUS", "P_CRISIS", "P_LIGHT_SLIP", "P_LIGHT_BEHIND",
    "P_HEAVY_BEHIND", "P_CATCHUP_SLIP", "P_CATCHUP_DRIFT", "P_CATCHUP_DEEP",
  ],
  F3: [
    "N_FIRST", "N_SLIP", "N_DRIFT", "N_SERIOUS", "N_CRISIS", "N_OFF_PLAN", "M_MIDDAY_MOCK",
    "X_BEHIND_1", "X_BEHIND_3", "X_BEHIND_7", "X_BELOW_PASS",
  ],
  F4: ["D_DONE", "D_DONE_COMEBACK", "D_OVER", "D_REST_BONUS"],
  F5: [
    "D_LOST_FIRST", "D_LOST_STREAK", "D_PARTIAL", "D_PARTIAL_BEHIND", "D_OFF_PLAN",
    "D_OFF_PLAN_BEHIND", "D_PLAN_DOES_NOT_FIT",
  ],
  F6: ["P_REST_CLEAN", "P_REST_BEHIND", "P_REST_MID", "P_REST_LAST", "P_HOLIDAY_AHEAD", "P_BACK_CLEAN", "P_BACK_BEHIND"],
  F7: ["P_FINAL_WEEK", "P_FINAL_WEEK_BEHIND", "P_EXAM_EVE", "P_EXAM_DAY", "P_PAST", "N_FINAL_WEEK", "D_EXAM_EVE"],
};

export const SLOT_BUCKETS = ["prescription", "midday", "nudge", "debrief", "extra"] as const;

/** Which slot bucket a key is sent in, read off its prefix. */
export function slotOfKey(key: string): (typeof SLOT_BUCKETS)[number] {
  if (key.startsWith("P_")) return "prescription";
  if (key.startsWith("N_")) return "nudge";
  if (key.startsWith("D_")) return "debrief";
  if (key.startsWith("M_")) return "midday";
  return "extra";
}

export function familyOfKey(key: string): Family | undefined {
  return FAMILIES.find((f) => (FAMILY_KEYS[f] as readonly string[]).includes(key));
}

/**
 * The day context a key implies, read off dialogueFor's ladder: which
 * horizon, holiday and dayShape buckets can produce it. Validator vectors and
 * the simulator use it so they never test a key on a day that cannot send it.
 */
export type KeyContext = { horizon: readonly string[]; holiday?: readonly string[]; dayShape?: readonly string[] };

const CALM = ["far", "mid", "near", "imminent"];
const WORKDAY = ["light", "normal", "heavy", "catch-up"];

export function keyContext(key: string): KeyContext {
  switch (key) {
    case "P_PAST": return { horizon: ["past"] };
    case "P_EXAM_DAY": return { horizon: ["exam-day"] };
    case "P_EXAM_EVE":
    case "D_EXAM_EVE": return { horizon: ["exam-eve"] };
    case "P_FINAL_WEEK":
    case "P_FINAL_WEEK_BEHIND": return { horizon: ["final-week"], dayShape: WORKDAY };
    case "N_FINAL_WEEK": return { horizon: ["final-week"], dayShape: WORKDAY };
    case "P_REST_MID": return { horizon: [...CALM, "final-week"], dayShape: ["rest"], holiday: ["mid-break"] };
    case "P_REST_LAST": return { horizon: [...CALM, "final-week"], dayShape: ["rest"], holiday: ["last-day"] };
    case "P_REST_CLEAN":
    case "P_REST_BEHIND": return { horizon: [...CALM, "final-week"], dayShape: ["rest"], holiday: ["none", "starts-tomorrow", "first-day-back"] };
    case "P_BACK_CLEAN":
    case "P_BACK_BEHIND": return { horizon: CALM, dayShape: WORKDAY, holiday: ["first-day-back"] };
    case "P_HOLIDAY_AHEAD": return { horizon: CALM, dayShape: WORKDAY, holiday: ["starts-tomorrow"] };
    case "P_LIGHT":
    case "P_LIGHT_SLIP":
    case "P_LIGHT_BEHIND": return { horizon: CALM, dayShape: ["light"] };
    case "P_HEAVY":
    case "P_HEAVY_BEHIND": return { horizon: CALM, dayShape: ["heavy"] };
    case "P_CATCHUP_SLIP":
    case "P_CATCHUP_DRIFT":
    case "P_CATCHUP_DEEP": return { horizon: CALM, dayShape: ["catch-up"] };
    case "N_OFF_PLAN": return { horizon: [...CALM, "final-week"], dayShape: WORKDAY };
    case "D_REST_BONUS": return { horizon: [...CALM, "final-week"], dayShape: ["rest"] };
    case "D_PLAN_DOES_NOT_FIT": return { horizon: [...CALM, "final-week"] };
  }
  if (key.startsWith("P_")) return { horizon: CALM, dayShape: ["normal"] };
  if (key.startsWith("N_")) return { horizon: CALM, dayShape: WORKDAY };
  if (key.startsWith("M_") || key.startsWith("X_")) return { horizon: [...CALM, "final-week"], dayShape: WORKDAY };
  return { horizon: [...CALM, "final-week"], dayShape: WORKDAY };
}

const CONTEXT_FACTS = ["horizon", "holiday", "dayShape"] as const;

/** True when a day with these facts could send this key. */
export function keyFits(key: string, v: Readonly<Record<string, unknown>>): boolean {
  const ctx = keyContext(key);
  return CONTEXT_FACTS.every((name) => {
    const allowed = ctx[name];
    return !allowed || v[name] === undefined || allowed.includes(String(v[name]));
  });
}

/** Moves a sampled vector's context facts into the key's context, in place. */
export function alignToKey(key: string, v: Record<string, unknown>, pick: <T>(xs: readonly T[]) => T): void {
  const ctx = keyContext(key);
  for (const name of CONTEXT_FACTS) {
    const allowed = ctx[name];
    if (allowed && !allowed.includes(String(v[name]))) v[name] = pick(allowed);
  }
}

const BOOL = ["false", "true"] as const;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
const ACC = ["few", "<60", "60-70", "70-80", "80+"] as const;

export const FACTS: readonly FactDef[] = [
  { name: "family", kind: "enum", values: FAMILIES, mentionable: false, desc: "Situation family. Set by the fragment's family field, never in criteria." },
  { name: "key", kind: "enum", values: ALL_KEYS, mentionable: false, desc: "DialogueKey from dialogueFor." },
  { name: "slot", kind: "enum", values: SLOT_BUCKETS, mentionable: false, desc: "Slot; every extra-N collapses to extra." },
  { name: "sendIndex", kind: "ordinal", values: range(0, 11), mentionable: false, desc: "0 for the first send today." },
  { name: "sendsToday", kind: "ordinal", values: range(3, 12), mentionable: false, desc: "Sends scheduled today." },
  { name: "timeBand", kind: "ordinal", values: ["dawn", "morning", "midday", "afternoon", "evening", "late"], mentionable: true, desc: "dawn <7, morning 7-11, midday 11-14, afternoon 14-17, evening 17-21, late 21+." },
  { name: "weekday", kind: "ordinal", values: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], mentionable: true, desc: "Local weekday." },
  { name: "weekend", kind: "bool", values: BOOL, mentionable: true, desc: "Saturday or Sunday." },
  { name: "season", kind: "enum", values: ["winter", "spring", "summer", "autumn"], mentionable: true, desc: "Flipped south of the equator." },
  { name: "daylight", kind: "ordinal", values: ["short", "mid", "long"], optional: true, mentionable: true, desc: "short <9.5 h, long >15 h. Absent without a city." },
  { name: "afterDark", kind: "bool", values: BOOL, optional: true, mentionable: true, desc: "Slot time after sunset. Absent without daylight." },
  { name: "weather", kind: "set", values: ["rain", "snow", "storm", "heat", "cold", "clear-warm", "dark-early", "none"], mentionable: true, desc: "Several tags at once; eq means contains, in means any of. none when unknown." },
  { name: "temp", kind: "ordinal", values: ["freezing", "cold", "mild", "warm", "hot"], optional: true, mentionable: true, desc: "Max temp: freezing <=0, cold <=3, warm >=20, hot >=30." },
  { name: "hasCity", kind: "bool", values: BOOL, mentionable: true, desc: "The plan has a city. Required true for {city}." },
  { name: "horizon", kind: "ordinal", values: ["far", "mid", "near", "imminent", "final-week", "exam-eve", "exam-day", "past"], mentionable: true, desc: "Distance to the exam." },
  { name: "phase", kind: "ordinal", values: ["build", "consolidate", "sharpen"], mentionable: true, desc: "Plan phase." },
  { name: "stage", kind: "ordinal", values: ["steps-1-2", "steps-3-4", "mock-window"], mentionable: true, desc: "Coach ladder stage." },
  { name: "holiday", kind: "enum", values: ["none", "starts-tomorrow", "mid-break", "last-day", "first-day-back"], mentionable: true, desc: "Holiday context." },
  { name: "streak", kind: "ordinal", values: ["on-track", "slip", "drifting", "serious", "crisis"], mentionable: true, desc: "Missed-day band." },
  { name: "dayShape", kind: "enum", values: ["rest", "light", "normal", "heavy", "catch-up"], mentionable: true, desc: "What the plan asks of today." },
  { name: "logging", kind: "ordinal", values: ["nothing", "off-plan", "partial", "complete", "over"], mentionable: true, desc: "Logged against asked." },
  { name: "behind", kind: "ordinal", values: ["0", "1-2", "3-6", "7+"], mentionable: true, desc: "Days of work outstanding." },
  { name: "coverage", kind: "ordinal", values: ["<25", "25-50", "50-75", "75-90", "90+"], mentionable: true, desc: "Coverage percent band." },
  { name: "belowPass", kind: "bool", values: BOOL, mentionable: true, desc: "Projection below the pass line." },
  { name: "infeasible", kind: "bool", values: BOOL, mentionable: true, desc: "Plan does not fit, no consent." },
  { name: "minutesDone", kind: "ordinal", values: ["0", "1-29", "30-59", "60-119", "120-239", "240+"], mentionable: true, desc: "Minutes worked today." },
  { name: "minutesRatio", kind: "ordinal", values: ["none", "some", "most", "full", "over"], mentionable: true, desc: "Done over planned: none 0, some <0.5, most <1, full <1.2, over >=1.2." },
  { name: "qToday", kind: "ordinal", values: ["0", "1-9", "10-29", "30-59", "60+"], mentionable: true, desc: "Questions logged today." },
  { name: "accToday", kind: "ordinal", values: ACC, mentionable: true, desc: "Accuracy today; few means under 10 questions." },
  { name: "acc7d", kind: "ordinal", values: ACC, mentionable: true, desc: "Accuracy over 7 days; few means under 10 questions." },
  { name: "accTrend", kind: "ordinal", values: ["dip", "flat", "lift"], optional: true, mentionable: true, desc: "Today vs 7 days, 10 points either way. Absent under 10 questions a side." },
  { name: "reviewsDone", kind: "ordinal", values: ["0", "1-2", "3+"], mentionable: true, desc: "Answer reviews done today." },
  { name: "reviewsOwed", kind: "ordinal", values: ["0", "1-2", "3+"], mentionable: true, desc: "Answer reviews pending." },
  { name: "stepToday", kind: "enum", values: ["s1", "s2", "s3", "s4", "s5", "none"], mentionable: true, desc: "Step with most minutes today." },
  { name: "stepPassedToday", kind: "ordinal", values: ["0", "1", "2+"], mentionable: true, desc: "Module steps passed today." },
  { name: "readingsDone", kind: "ordinal", values: ["0", "1", "2+"], mentionable: true, desc: "Step 1 completions today." },
  { name: "weekRatio", kind: "ordinal", values: ["<0.5", "0.5-0.9", "0.9-1.1", ">1.1"], mentionable: true, desc: "Week so far, done over planned." },
  { name: "mockAgo", kind: "ordinal", values: ["0", "1", "2-7", "8+", "never"], mentionable: true, desc: "Days since the latest mock." },
  { name: "mockBand", kind: "ordinal", values: ["<60", "60-70", "70+"], optional: true, mentionable: true, desc: "Latest mock score. Absent when mockAgo is never." },
  { name: "confToday", kind: "ordinal", values: ["none", "low", "mid", "high"], mentionable: true, desc: "Mean confidence today: low <=2 of 5, high >=4." },
  { name: "postponedToday", kind: "ordinal", values: ["0", "1", "2+"], mentionable: true, desc: "Tasks postponed today." },
  { name: "postponed7d", kind: "ordinal", values: ["0", "1-2", "3-4", "5+"], mentionable: true, desc: "Tasks postponed in 7 days." },
  { name: "lateSession", kind: "bool", values: BOOL, mentionable: true, desc: "First record today came after the nudge hour." },
  { name: "noteTone", kind: "enum", values: ["none", "negative", "positive", "neutral"], mentionable: false, desc: "Lexicon over today's notes. Never quote or name it." },
  { name: "activeStreak", kind: "ordinal", values: ["0", "1-2", "3-4", "5-9", "10+"], mentionable: true, desc: "Consecutive study days." },
  { name: "bestStreak", kind: "bool", values: BOOL, mentionable: true, desc: "activeStreak equals the lifetime best and is >= 5." },
  { name: "mind", kind: "enum", values: ["frustration", "fatigue", "recovery", "overloaded", "drifting", "flow", "momentum", "steady"], mentionable: false, desc: "Inferred behaviour state. Drives tone; copy never names it." },
  { name: "coachTone", kind: "enum", values: ["gentle", "standard", "sharp"], mentionable: false, desc: "User setting." },
  { name: "lastShape", kind: "enum", values: [...SHAPES, "none"], mentionable: false, desc: "Shape of the previous send today, none for the first." },
];

export const FACT_BY_NAME: ReadonlyMap<string, FactDef> = new Map(FACTS.map((f) => [f.name, f]));
export const MENTIONABLE_FACTS: readonly string[] = FACTS.filter((f) => f.mentionable).map((f) => f.name);

/**
 * Facts that read as pressure. F7 keeps the warm voice, so its fragments may
 * not gate on these.
 */
export const PRESSURE_FACTS: readonly string[] = [
  "behind", "streak", "belowPass", "infeasible", "coverage", "postponedToday", "postponed7d", "weekRatio", "minutesRatio",
];

/** Resolves static facts plus the ledger families `said.<fact>` and `saidShape.<shape>`. */
export function resolveFact(name: string): FactDef | undefined {
  const known = FACT_BY_NAME.get(name);
  if (known) return known;
  if (name.startsWith("said.")) {
    const inner = FACT_BY_NAME.get(name.slice(5));
    if (!inner || !inner.mentionable) return undefined;
    return { name, kind: "bool", values: BOOL, mentionable: false, desc: `${inner.name} already mentioned today.` };
  }
  if (name.startsWith("saidShape.")) {
    if (!(SHAPES as readonly string[]).includes(name.slice(10))) return undefined;
    return { name, kind: "ordinal", values: ["0", "1", "2"], mentionable: false, desc: "Times that shape was used today." };
  }
  return undefined;
}

export const OPS = ["eq", "in", "gte", "lte", "absent"] as const;
export type Op = (typeof OPS)[number];
export type CriterionValue = string | boolean | string[];
export type Criterion = { fact: string; op: Op; value?: CriterionValue };

/** A fact vector: bucket string, boolean, or string[] for `set` facts. Missing key means absent. */
export type FactValue = string | boolean | readonly string[];
export type FactVector = Readonly<Record<string, FactValue | undefined>>;

const str = (v: string | boolean) => (typeof v === "boolean" ? String(v) : v);

/** Checks one criterion against the catalogue. Returns readable errors, empty when valid. */
export function validateCriterion(c: Criterion): string[] {
  const def = resolveFact(c.fact);
  if (!def) {
    if (c.fact.startsWith("said.")) return [`said.${c.fact.slice(5)}: not a mentionable fact`];
    return [`unknown fact "${c.fact}"`];
  }
  if (c.fact === "family") return [`do not test family in criteria; use the fragment's family field`];
  const where = `${c.fact} ${c.op}`;
  if (c.op === "absent") {
    if (c.value !== undefined) return [`${where}: absent takes no value`];
    if (!def.optional) return [`${where}: ${c.fact} is never absent`];
    return [];
  }
  if (c.value === undefined) return [`${where}: needs a value`];
  if (c.op === "in") {
    if (!Array.isArray(c.value) || c.value.length < 2) return [`${where}: needs an array of at least 2 values`];
    const errs = c.value.filter((v) => !def.values.includes(v)).map((v) => `${where}: "${v}" is not a bucket (${def.values.join(", ")})`);
    if (new Set(c.value).size !== c.value.length) errs.push(`${where}: repeated value`);
    return errs;
  }
  if (Array.isArray(c.value)) return [`${where}: takes one value, not an array`];
  if (def.kind === "bool" && typeof c.value !== "boolean") return [`${where}: ${c.fact} is boolean, use true or false without quotes`];
  if (def.kind !== "bool" && typeof c.value !== "string") return [`${where}: value must be a string bucket`];
  if ((c.op === "gte" || c.op === "lte") && def.kind !== "ordinal") return [`${where}: gte/lte need an ordinal fact, ${c.fact} is ${def.kind}`];
  if (!def.values.includes(str(c.value))) return [`${where}: "${str(c.value)}" is not a bucket (${def.values.join(", ")})`];
  return [];
}

const ABSENT = "\u0000absent";

/**
 * Values each fact can still take when every criterion passes, with the
 * structural implications folded in (family to key to slot, weekend to
 * weekday, a said fact means an earlier send). `set` facts are not narrowed.
 * Assumes criteria already passed validateCriterion.
 */
export function possibleValues(criteria: readonly Criterion[], family?: Family): Map<string, Set<string>> {
  const dom = new Map<string, Set<string>>();
  const get = (name: string): Set<string> => {
    let d = dom.get(name);
    if (!d) {
      const def = resolveFact(name)!;
      d = new Set(def.values);
      if (def.optional) d.add(ABSENT);
      dom.set(name, d);
    }
    return d;
  };
  const keep = (name: string, ok: (v: string) => boolean) => {
    const d = get(name);
    for (const v of [...d]) if (!ok(v)) d.delete(v);
  };
  for (const f of FACTS) get(f.name);
  for (const c of criteria) {
    const def = resolveFact(c.fact);
    if (!def || def.kind === "set") continue;
    const idx = (v: string) => def.values.indexOf(v);
    switch (c.op) {
      case "absent": keep(c.fact, (v) => v === ABSENT); break;
      case "eq": keep(c.fact, (v) => v === str(c.value as string | boolean)); break;
      case "in": keep(c.fact, (v) => (c.value as string[]).includes(v)); break;
      case "gte": keep(c.fact, (v) => v !== ABSENT && idx(v) >= idx(c.value as string)); break;
      case "lte": keep(c.fact, (v) => v !== ABSENT && idx(v) <= idx(c.value as string)); break;
    }
  }
  if (family) keep("key", (k) => (FAMILY_KEYS[family] as readonly string[]).includes(k));
  const slots = new Set<string>([...get("key")].map(slotOfKey));
  keep("slot", (s) => slots.has(s));
  const ledgerHit = criteria.some(
    (c) =>
      (c.fact.startsWith("said.") && c.op === "eq" && c.value === true) ||
      (c.fact.startsWith("saidShape.") && possibleExcludesZero(c)),
  );
  if (ledgerHit) keep("sendIndex", (v) => v !== "0");
  const we = get("weekend");
  if (!we.has("true")) keep("weekday", (d) => d !== "sat" && d !== "sun");
  if (!we.has("false")) keep("weekday", (d) => d === "sat" || d === "sun");
  const days = [...get("weekday")];
  if (!days.some((d) => d === "sat" || d === "sun")) keep("weekend", (v) => v === "false");
  if (!days.some((d) => d !== "sat" && d !== "sun")) keep("weekend", (v) => v === "true");
  if (![...get("daylight")].some((v) => v !== ABSENT)) keep("afterDark", (v) => v === ABSENT);
  if (!get("afterDark").has(ABSENT)) keep("daylight", (v) => v !== ABSENT);
  if (!get("mockAgo").has("never")) keep("mockBand", (v) => v !== ABSENT);
  if (![...get("mockAgo")].some((v) => v !== "never")) keep("mockBand", (v) => v === ABSENT);
  return dom;
}

function possibleExcludesZero(c: Criterion): boolean {
  if (c.op === "gte") return c.value !== "0";
  if (c.op === "eq") return c.value !== "0";
  if (c.op === "in") return Array.isArray(c.value) && !c.value.includes("0");
  return false;
}

export { ABSENT as ABSENT_VALUE };

/** True when some fact vector in `family` passes every criterion. */
export function isSatisfiable(criteria: readonly Criterion[], family?: Family): boolean {
  for (const d of possibleValues(criteria, family).values()) if (d.size === 0) return false;
  return true;
}

/** Validates a criteria list: each criterion, then that the list can pass at all. */
export function validateCriteria(criteria: readonly Criterion[]): string[] {
  const errs = criteria.flatMap(validateCriterion);
  if (errs.length > 0) return errs;
  if (!isSatisfiable(criteria)) errs.push("criteria contradict each other; no fact vector passes them all");
  return errs;
}

/** Runtime test of criteria against a vector. Shared by the selector and the floors check. */
export function evaluateCriteria(criteria: readonly Criterion[], facts: FactVector): boolean {
  for (const c of criteria) {
    const def = resolveFact(c.fact);
    if (!def) return false;
    const raw = facts[c.fact];
    if (c.op === "absent") {
      if (raw !== undefined) return false;
      continue;
    }
    if (raw === undefined) return false;
    if (def.kind === "set") {
      const have = Array.isArray(raw) ? (raw as readonly string[]) : [String(raw)];
      const want = c.op === "in" ? (c.value as string[]) : [str(c.value as string)];
      if (!want.some((w) => have.includes(w))) return false;
      continue;
    }
    const v = String(raw);
    const idx = (x: string) => def.values.indexOf(x);
    switch (c.op) {
      case "eq": if (v !== str(c.value as string | boolean)) return false; break;
      case "in": if (!(c.value as string[]).includes(v)) return false; break;
      case "gte": if (idx(v) < 0 || idx(v) < idx(c.value as string)) return false; break;
      case "lte": if (idx(v) < 0 || idx(v) > idx(c.value as string)) return false; break;
    }
  }
  return true;
}
