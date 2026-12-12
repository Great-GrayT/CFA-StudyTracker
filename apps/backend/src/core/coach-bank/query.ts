/**
 * The fact query: raw day data in, fact buckets and render vars out. Pure; the
 * sender (lib/FUNC-coach.ts) does the reads. Split in two because most facts
 * hold for the whole day and a few (slot, time, mind) change per send.
 */

import { weatherTags, type Observation } from "../weather.ts";
import { familyOfKey, type FactValue, type FactVector } from "./facts.ts";
import { inferMind, type MindInput } from "./mind.ts";

export type TaskRaw = {
  estimatedMinutes: number;
  actualMinutes: number | null;
  workMinutes: number | null;
  answerReviewMinutes: number | null;
  answerReviewDone: boolean;
  status: string;
  /** postponedFrom is set: the cell carries a missed day's work. */
  postponed: boolean;
  step: number;
};

export type LogRaw = {
  questionsAnswered: number;
  questionsCorrect: number;
  confidence: number;
  /** Local minutes after midnight the row was written. */
  localMinutes: number;
  note: string | null;
};

export type MinutePair = { plannedMin: number; doneMin: number };

export type DayRaw = {
  localDate: string;
  latitude: number | null;
  city: string | null;
  observation: Observation | null;
  state: {
    horizon: string; phase: string; stage: string; holiday: string; streak: string; shape: string;
    logging: string; daysBehind: number; belowPass: boolean; infeasible: boolean;
  };
  coveragePercent: number;
  tasksToday: TaskRaw[];
  postponed7d: number;
  logsToday: LogRaw[];
  /** The 7 days before today. */
  logsPrior7d: Array<{ questionsAnswered: number; questionsCorrect: number }>;
  declarationConfidenceToday: number[];
  reviewsOwed: number;
  stepsPassedToday: number;
  readingsDoneToday: number;
  /** Monday to today. Null without a projection. */
  week: MinutePair | null;
  last3: MinutePair | null;
  yesterday: MinutePair | null;
  latestMock: { daysAgo: number; score: number } | null;
  streakRun: { active: number; best: number; gapBefore: number };
  lateDaysOfLast3: number;
  /** Local nudge time in minutes after midnight. */
  nudgeMinutes: number;
  coachTone?: string;
  /** DialogueVars as they stand (name already from greetingName). */
  baseVars: Record<string, string | number>;
};

export type SlotRaw = {
  key: string;
  slot: string;
  sendIndex: number;
  sendsToday: number;
  hour: number;
  minute: number;
  /** Time of the latest earlier send today, for callback vars. */
  earlier?: { hour: number; minute: number } | null;
};

export type DayFacts = {
  facts: Record<string, FactValue | undefined>;
  vars: Record<string, string>;
  mind: Omit<MindInput, "atOrAfterNudge">;
  daylightHours: number | null;
  nudgeMinutes: number;
};

// buckets

const FINISHED = new Set(["done", "partial", "completed"]);
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const STEP_LABELS: Record<string, string> = {
  s1: "reading", s2: "practice questions", s3: "review", s4: "review questions", s5: "mock work",
};

export function timeBandFor(hour: number): string {
  if (hour < 7) return "dawn";
  if (hour < 11) return "morning";
  if (hour < 14) return "midday";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "late";
}

export function seasonFor(localDate: string, latitude: number | null): string {
  const month = Number(localDate.slice(5, 7));
  const north = month === 12 || month <= 2 ? "winter" : month <= 5 ? "spring" : month <= 8 ? "summer" : "autumn";
  if (latitude === null || latitude >= 0) return north;
  return { winter: "summer", summer: "winter", spring: "autumn", autumn: "spring" }[north]!;
}

export function accBucket(answered: number, correct: number): string {
  if (answered < 10) return "few";
  const pct = (100 * correct) / answered;
  if (pct < 60) return "<60";
  if (pct < 70) return "60-70";
  if (pct < 80) return "70-80";
  return "80+";
}

function ratioBucket(done: number, planned: number): string {
  if (done <= 0) return "none";
  if (planned <= 0) return "over";
  const r = done / planned;
  if (r < 0.5) return "some";
  if (r < 1) return "most";
  if (r < 1.2) return "full";
  return "over";
}

const band = (n: number, cuts: Array<[number, string]>, top: string) => cuts.find(([max]) => n <= max)?.[1] ?? top;

const minutesBucket = (m: number) => band(m, [[0, "0"], [29, "1-29"], [59, "30-59"], [119, "60-119"], [239, "120-239"]], "240+");
const qBucket = (q: number) => band(q, [[0, "0"], [9, "1-9"], [29, "10-29"], [59, "30-59"]], "60+");
const count012 = (n: number) => band(n, [[0, "0"], [1, "1"]], "2+");
const reviewsBucket = (n: number) => band(n, [[0, "0"], [2, "1-2"]], "3+");
const postponed7dBucket = (n: number) => band(n, [[0, "0"], [2, "1-2"], [4, "3-4"]], "5+");
const streakBucket = (n: number) => band(n, [[0, "0"], [2, "1-2"], [4, "3-4"], [9, "5-9"]], "10+");
const behindBucket = (n: number) => band(n, [[0, "0"], [2, "1-2"], [6, "3-6"]], "7+");
const mockAgoBucket = (d: number) => band(d, [[0, "0"], [1, "1"], [7, "2-7"]], "8+");

function coverageBucket(p: number): string {
  if (p < 25) return "<25";
  if (p < 50) return "25-50";
  if (p < 75) return "50-75";
  if (p < 90) return "75-90";
  return "90+";
}

function tempBucket(c: number): string {
  if (c <= 0) return "freezing";
  if (c <= 3) return "cold";
  if (c >= 30) return "hot";
  if (c >= 20) return "warm";
  return "mild";
}

function weekRatioBucket(w: MinutePair | null): { bucket: string; percent: number } {
  if (!w || w.plannedMin <= 0) return w && w.doneMin > 0 ? { bucket: ">1.1", percent: 100 } : { bucket: "0.9-1.1", percent: 100 };
  const r = w.doneMin / w.plannedMin;
  const bucket = r < 0.5 ? "<0.5" : r < 0.9 ? "0.5-0.9" : r <= 1.1 ? "0.9-1.1" : ">1.1";
  return { bucket, percent: Math.round(100 * r) };
}

const NUMBER_WORDS = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"];
const MINUTE_WORDS: Record<number, string> = { 5: "five", 10: "ten", 15: "quarter", 20: "twenty", 25: "twenty-five" };

/** Local clock time as spoken in Britain, to the nearest five minutes ("half six"). */
export function timeInWords(hour: number, minute: number): string {
  let m = Math.round(minute / 5) * 5;
  let h = hour;
  if (m === 60) {
    m = 0;
    h += 1;
  }
  const word = (x: number) => NUMBER_WORDS[((x % 12) + 12) % 12];
  if (m === 0) return `${word(h)} o'clock`;
  if (m === 30) return `half ${word(h)}`;
  if (m < 30) return `${MINUTE_WORDS[m]} past ${word(h)}`;
  return `${MINUTE_WORDS[60 - m]} to ${word(h + 1)}`;
}

function partOfDay(hour: number): string {
  if (hour < 12) return "this morning";
  if (hour < 17) return "this afternoon";
  return "this evening";
}

// note tone

const NEGATIVE = /\b(struggl\w*|confus\w*|lost|stuck|hard|harder|awful|terrible|hate[ds]?|fail\w*|difficult|bad|frustrat\w*|overwhelm\w*|tired|exhaust\w*|can'?t|cannot|no idea|made no sense|messy|slow|forgot|forgotten|wrong)\b/gi;
const POSITIVE = /\b(good|great|easy|easier|clear|clicked|clicks|understood|understand|confident|enjoy\w*|nailed|solid|progress|fun|better|smooth|got it|makes sense|made sense|happy|strong)\b/gi;

/** Offline keyword lexicon over today's notes. Notes are never quoted, only weighed. */
export function noteTone(notes: readonly (string | null)[]): string {
  const text = notes.filter((n): n is string => !!n && n.trim().length > 0).join(" ");
  if (!text) return "none";
  const neg = text.match(NEGATIVE)?.length ?? 0;
  const pos = text.match(POSITIVE)?.length ?? 0;
  if (neg > pos) return "negative";
  if (pos > neg) return "positive";
  return "neutral";
}

// builders

function minutesOf(t: TaskRaw): number {
  const work = t.actualMinutes ?? (FINISHED.has(t.status) ? (t.workMinutes ?? t.estimatedMinutes) : 0);
  return work + (t.answerReviewMinutes ?? 0);
}

export function buildDayFacts(raw: DayRaw): DayFacts {
  const f: Record<string, FactValue | undefined> = {};
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.baseVars)) vars[k] = String(v);

  const date = new Date(`${raw.localDate}T00:00:00Z`);
  const dow = date.getUTCDay();
  f.weekday = WEEKDAYS[dow];
  f.weekend = dow === 0 || dow === 6;
  vars.weekdayName = WEEKDAY_NAMES[dow];
  f.season = seasonFor(raw.localDate, raw.latitude);

  const obs = raw.observation;
  if (obs) {
    const h = obs.daylightHours;
    f.daylight = h < 9.5 ? "short" : h > 15 ? "long" : "mid";
    f.temp = tempBucket(obs.tempMaxC);
    vars.daylightHours = h.toFixed(1);
    vars.tempC = String(Math.round(obs.tempMaxC));
  }
  const tags = obs ? weatherTags(obs) : [];
  f.weather = tags.length ? tags : ["none"];
  f.hasCity = !!raw.city;
  if (raw.city) vars.city = raw.city;

  const s = raw.state;
  f.horizon = s.horizon;
  f.phase = s.phase;
  f.stage = s.stage;
  f.holiday = s.holiday;
  f.streak = s.streak;
  f.dayShape = s.shape;
  f.logging = s.logging;
  f.behind = behindBucket(s.daysBehind);
  f.coverage = coverageBucket(raw.coveragePercent);
  f.belowPass = s.belowPass;
  f.infeasible = s.infeasible;

  // Work today.
  const minutesDone = raw.tasksToday.reduce((a, t) => a + minutesOf(t), 0);
  const planned = raw.tasksToday.reduce((a, t) => a + t.estimatedMinutes, 0);
  f.minutesDone = minutesBucket(minutesDone);
  f.minutesRatio = ratioBucket(minutesDone, planned);
  vars.minutesDone = String(minutesDone);

  const byStep = new Map<number, number>();
  for (const t of raw.tasksToday) byStep.set(t.step, (byStep.get(t.step) ?? 0) + minutesOf(t));
  let best = 0;
  let stepToday = "none";
  for (const [step, min] of [...byStep].sort((a, b) => a[0] - b[0])) {
    if (min > best && step >= 1 && step <= 5) {
      best = min;
      stepToday = `s${step}`;
    }
  }
  f.stepToday = stepToday;
  if (stepToday !== "none") vars.stepLabel = STEP_LABELS[stepToday];

  const reviewsDone = raw.tasksToday.filter((t) => t.answerReviewDone).length;
  f.reviewsDone = reviewsBucket(reviewsDone);
  f.reviewsOwed = reviewsBucket(raw.reviewsOwed);
  vars.reviewsDone = String(reviewsDone);
  vars.reviewsOwed = String(raw.reviewsOwed);
  f.stepPassedToday = count012(raw.stepsPassedToday);
  f.readingsDone = count012(raw.readingsDoneToday);
  vars.stepsPassed = String(raw.stepsPassedToday);
  vars.readingsDone = String(raw.readingsDoneToday);

  // Questions and accuracy.
  const qT = raw.logsToday.reduce((a, l) => a + l.questionsAnswered, 0);
  const cT = raw.logsToday.reduce((a, l) => a + l.questionsCorrect, 0);
  const qP = raw.logsPrior7d.reduce((a, l) => a + l.questionsAnswered, 0);
  const cP = raw.logsPrior7d.reduce((a, l) => a + l.questionsCorrect, 0);
  f.qToday = qBucket(qT);
  f.accToday = accBucket(qT, cT);
  f.acc7d = accBucket(qT + qP, cT + cP);
  vars.qToday = String(qT);
  if (qT > 0) vars.accToday = String(Math.round((100 * cT) / qT));
  if (qT + qP > 0) vars.acc7d = String(Math.round((100 * (cT + cP)) / (qT + qP)));
  if (qT >= 10 && qP >= 10) {
    const diff = (100 * cT) / qT - (100 * cP) / qP;
    f.accTrend = diff <= -10 ? "dip" : diff >= 10 ? "lift" : "flat";
    vars.accDelta = String(Math.round(Math.abs(diff)));
  }

  const conf = [...raw.logsToday.map((l) => l.confidence), ...raw.declarationConfidenceToday];
  if (conf.length === 0) f.confToday = "none";
  else {
    const mean = conf.reduce((a, c) => a + c, 0) / conf.length;
    f.confToday = mean <= 2 ? "low" : mean >= 4 ? "high" : "mid";
  }

  const week = weekRatioBucket(raw.week);
  f.weekRatio = week.bucket;
  vars.weekPercent = String(week.percent);

  if (raw.latestMock) {
    f.mockAgo = mockAgoBucket(raw.latestMock.daysAgo);
    const sc = raw.latestMock.score;
    f.mockBand = sc < 60 ? "<60" : sc < 70 ? "60-70" : "70+";
    vars.mockScore = String(sc);
    vars.mockDaysAgo = String(raw.latestMock.daysAgo);
  } else f.mockAgo = "never";

  const postponedToday = raw.tasksToday.filter((t) => t.postponed).length;
  f.postponedToday = count012(postponedToday);
  f.postponed7d = postponed7dBucket(raw.postponed7d);
  vars.postponed7d = String(raw.postponed7d);

  const first = raw.logsToday.length ? Math.min(...raw.logsToday.map((l) => l.localMinutes)) : null;
  f.lateSession = first !== null && first > raw.nudgeMinutes;
  f.noteTone = noteTone(raw.logsToday.map((l) => l.note));

  const run = raw.streakRun;
  f.activeStreak = streakBucket(run.active);
  f.bestStreak = run.active >= 5 && run.active >= run.best;
  vars.activeStreak = String(run.active);
  f.coachTone = raw.coachTone && ["gentle", "standard", "sharp"].includes(raw.coachTone) ? raw.coachTone : "standard";

  const ratio = (p: MinutePair | null) => (p && p.plannedMin > 0 ? p.doneMin / p.plannedMin : null);
  const mind: DayFacts["mind"] = {
    accTrend: f.accTrend as string | undefined,
    confToday: f.confToday as string,
    noteTone: f.noteTone as string,
    mockAgo: f.mockAgo as string,
    mockBand: f.mockBand as string | undefined,
    postponedToday: f.postponedToday as string,
    postponed7d: f.postponed7d as string,
    accToday: f.accToday as string,
    last3Ratio: ratio(raw.last3),
    lateDaysOfLast3: raw.lateDaysOfLast3,
    minutesDoneRaw: minutesDone,
    activeStreak: f.activeStreak as string,
    gapBeforeStreak: run.gapBefore,
    infeasible: s.infeasible,
    dayShape: s.shape,
    behind: f.behind as string,
    streak: s.streak,
    minutesRatio: f.minutesRatio as string,
    yesterdayRatio: raw.yesterday ? ratioBucket(raw.yesterday.doneMin, raw.yesterday.plannedMin) : "none",
    weekRatio: f.weekRatio as string,
  };

  return { facts: f, vars, mind, daylightHours: obs ? obs.daylightHours : null, nudgeMinutes: raw.nudgeMinutes };
}

const clampStr = (n: number, lo: number, hi: number) => String(Math.min(hi, Math.max(lo, n)));

/** Adds the per-send facts (key, slot, time, mind) to the day's facts. */
export function slotFacts(day: DayFacts, s: SlotRaw): { facts: FactVector; vars: Record<string, string> } {
  const f: Record<string, FactValue | undefined> = { ...day.facts };
  const vars = { ...day.vars };
  const family = familyOfKey(s.key);
  if (family) f.family = family;
  f.key = s.key;
  f.slot = s.slot.startsWith("extra") ? "extra" : s.slot;
  f.sendIndex = clampStr(s.sendIndex, 0, 11);
  f.sendsToday = clampStr(s.sendsToday, 3, 12);
  f.timeBand = timeBandFor(s.hour);
  if (day.daylightHours !== null) f.afterDark = s.hour + s.minute / 60 > 12 + day.daylightHours / 2;
  vars.slotTime = timeInWords(s.hour, s.minute);
  if (s.earlier) {
    vars.earlierSlot = partOfDay(s.earlier.hour);
    vars.earlierSlotTime = timeInWords(s.earlier.hour, s.earlier.minute);
  }
  const atOrAfterNudge = s.slot === "nudge" || s.slot === "debrief" || s.hour * 60 + s.minute >= day.nudgeMinutes;
  f.mind = inferMind({ ...day.mind, atOrAfterNudge });
  for (const [k, v] of Object.entries(f)) if (v === undefined) delete f[k];
  return { facts: f, vars };
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Consecutive study days ending today (or yesterday, when today has no work
 * yet), the lifetime best run, and the missed study days right before the
 * current run. A day that is not a study day (no hours planned) neither
 * breaks nor extends a run.
 */
export function streakRun(
  studied: ReadonlySet<string>,
  isStudyDay: (iso: string) => boolean,
  today: string,
  start: string,
): { active: number; best: number; gapBefore: number } {
  let best = 0;
  let run = 0;
  for (let d = start; d <= today; d = addDays(d, 1)) {
    if (studied.has(d)) best = Math.max(best, ++run);
    else if (isStudyDay(d) && d !== today) run = 0;
  }
  let active = 0;
  let d = today;
  if (!studied.has(d)) d = addDays(d, -1);
  for (; d >= start; d = addDays(d, -1)) {
    if (studied.has(d)) active++;
    else if (isStudyDay(d)) break;
  }
  let gapBefore = 0;
  for (; d >= start && !studied.has(d); d = addDays(d, -1)) if (isStudyDay(d)) gapBefore++;
  return { active, best, gapBefore };
}
