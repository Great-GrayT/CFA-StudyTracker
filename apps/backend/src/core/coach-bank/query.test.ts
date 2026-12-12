import { describe, expect, test } from "vitest";
import { FACT_BY_NAME } from "./facts.ts";
import {
  accBucket,
  buildDayFacts,
  noteTone,
  seasonFor,
  slotFacts,
  streakRun,
  timeBandFor,
  timeInWords,
  type DayRaw,
  type TaskRaw,
} from "./query.ts";

const task = (p: Partial<TaskRaw> = {}): TaskRaw => ({
  estimatedMinutes: 60,
  actualMinutes: null,
  workMinutes: null,
  answerReviewMinutes: null,
  answerReviewDone: false,
  status: "pending",
  postponed: false,
  step: 2,
  ...p,
});

function dayRaw(p: Partial<DayRaw> = {}): DayRaw {
  return {
    localDate: "2027-01-04",
    latitude: 51.5,
    city: "London",
    observation: { weatherCode: 61, tempMaxC: 2, daylightHours: 8 },
    state: {
      horizon: "mid", phase: "build", stage: "steps-1-2", holiday: "none", streak: "on-track",
      shape: "normal", logging: "nothing", daysBehind: 0, belowPass: false, infeasible: false,
    },
    coveragePercent: 40,
    tasksToday: [task()],
    postponed7d: 0,
    logsToday: [],
    logsPrior7d: [],
    declarationConfidenceToday: [],
    reviewsOwed: 0,
    stepsPassedToday: 0,
    readingsDoneToday: 0,
    week: { plannedMin: 300, doneMin: 150 },
    last3: { plannedMin: 180, doneMin: 180 },
    yesterday: { plannedMin: 60, doneMin: 60 },
    latestMock: null,
    streakRun: { active: 0, best: 0, gapBefore: 0 },
    lateDaysOfLast3: 0,
    nudgeMinutes: 20 * 60,
    coachTone: "standard",
    baseVars: { name: "Ana", daysToExam: 90 },
    ...p,
  };
}

const slot = { key: "P_NORMAL", slot: "prescription", sendIndex: 0, sendsToday: 3, hour: 6, minute: 30 };

describe("bucket helpers", () => {
  test("time bands follow the spec's hour cut points", () => {
    expect([6, 7, 10, 11, 13, 14, 16, 17, 20, 21, 23].map(timeBandFor)).toEqual([
      "dawn", "morning", "morning", "midday", "midday", "afternoon", "afternoon", "evening", "evening", "late", "late",
    ]);
  });

  test("seasons flip south of the equator", () => {
    expect(seasonFor("2027-01-04", 51)).toBe("winter");
    expect(seasonFor("2027-01-04", -33)).toBe("summer");
    expect(seasonFor("2027-04-10", -33)).toBe("autumn");
    expect(seasonFor("2027-10-10", 10)).toBe("autumn");
    expect(seasonFor("2027-07-01", null)).toBe("summer");
  });

  test("accuracy needs ten questions", () => {
    expect(accBucket(9, 9)).toBe("few");
    expect(accBucket(10, 5)).toBe("<60");
    expect(accBucket(10, 6)).toBe("60-70");
    expect(accBucket(10, 7)).toBe("70-80");
    expect(accBucket(10, 8)).toBe("80+");
  });

  test("times read the British way", () => {
    expect(timeInWords(6, 30)).toBe("half six");
    expect(timeInWords(20, 0)).toBe("eight o'clock");
    expect(timeInWords(22, 15)).toBe("quarter past ten");
    expect(timeInWords(7, 45)).toBe("quarter to eight");
    expect(timeInWords(13, 10)).toBe("ten past one");
    expect(timeInWords(11, 58)).toBe("twelve o'clock");
    expect(timeInWords(9, 35)).toBe("twenty-five to ten");
  });

  test("note tone reads a small lexicon", () => {
    expect(noteTone([])).toBe("none");
    expect(noteTone(["", "  "])).toBe("none");
    expect(noteTone(["really struggled, totally confused"])).toBe("negative");
    expect(noteTone(["it finally clicked, felt good"])).toBe("positive");
    expect(noteTone(["chapter 4"])).toBe("neutral");
  });
});

describe("buildDayFacts and slotFacts", () => {
  test("every bucket is a registered value", () => {
    const { facts } = slotFacts(buildDayFacts(dayRaw()), slot);
    for (const [name, v] of Object.entries(facts)) {
      const def = FACT_BY_NAME.get(name);
      if (!def || v === undefined) continue;
      const values = Array.isArray(v) ? v : [String(v)];
      for (const x of values) expect(def.values, `${name}=${x}`).toContain(x);
    }
  });

  test("place, time and weather facts", () => {
    const { facts, vars } = slotFacts(buildDayFacts(dayRaw()), { ...slot, hour: 17, minute: 0 });
    expect(facts.family).toBe("F1");
    expect(facts.slot).toBe("prescription");
    expect(facts.weekday).toBe("mon");
    expect(facts.weekend).toBe(false);
    expect(facts.season).toBe("winter");
    expect(facts.daylight).toBe("short");
    // 12 + 8/2 = 16:00 sunset, 17:00 is after dark.
    expect(facts.afterDark).toBe(true);
    expect(facts.weather).toEqual(["rain", "cold", "dark-early"]);
    expect(facts.temp).toBe("cold");
    expect(facts.hasCity).toBe(true);
    expect(vars.city).toBe("London");
    expect(vars.weekdayName).toBe("Monday");
    expect(vars.slotTime).toBe("five o'clock");
    expect(vars.daylightHours).toBe("8.0");
    expect(vars.tempC).toBe("2");
  });

  test("no observation leaves daylight, afterDark and temp absent and weather none", () => {
    const { facts, vars } = slotFacts(buildDayFacts(dayRaw({ observation: null, city: null })), slot);
    expect(facts.daylight).toBeUndefined();
    expect(facts.afterDark).toBeUndefined();
    expect(facts.temp).toBeUndefined();
    expect(facts.weather).toEqual(["none"]);
    expect(facts.hasCity).toBe(false);
    expect(vars.city).toBeUndefined();
  });

  test("minutes worked use actual, then work minutes on finished tasks, plus answer review", () => {
    const raw = dayRaw({
      tasksToday: [
        task({ estimatedMinutes: 60, actualMinutes: 50, answerReviewMinutes: 10, answerReviewDone: true, status: "done", step: 2 }),
        task({ estimatedMinutes: 60, workMinutes: 40, status: "done", step: 1 }),
        task({ estimatedMinutes: 60, workMinutes: 40, status: "pending", step: 3 }),
      ],
    });
    const { facts, vars } = slotFacts(buildDayFacts(raw), slot);
    expect(vars.minutesDone).toBe("100");
    expect(facts.minutesDone).toBe("60-119");
    expect(facts.minutesRatio).toBe("most");
    expect(facts.stepToday).toBe("s2");
    expect(facts.reviewsDone).toBe("1-2");
  });

  test("questions, accuracy and the 7-day trend", () => {
    const raw = dayRaw({
      logsToday: [{ questionsAnswered: 20, questionsCorrect: 18, confidence: 4, localMinutes: 600, note: null }],
      logsPrior7d: [{ questionsAnswered: 40, questionsCorrect: 26 }],
    });
    const { facts, vars } = slotFacts(buildDayFacts(raw), slot);
    expect(facts.qToday).toBe("10-29");
    expect(facts.accToday).toBe("80+");
    expect(facts.acc7d).toBe("70-80");
    expect(facts.accTrend).toBe("lift");
    expect(vars.accDelta).toBe("25");
    expect(facts.confToday).toBe("high");
    expect(facts.lateSession).toBe(false);
  });

  test("trend is absent without ten questions on each side", () => {
    const raw = dayRaw({ logsToday: [{ questionsAnswered: 20, questionsCorrect: 18, confidence: 4, localMinutes: 600, note: null }] });
    expect(slotFacts(buildDayFacts(raw), slot).facts.accTrend).toBeUndefined();
  });

  test("a first session after the nudge hour is late", () => {
    const raw = dayRaw({ logsToday: [{ questionsAnswered: 0, questionsCorrect: 0, confidence: 3, localMinutes: 21 * 60, note: null }] });
    expect(slotFacts(buildDayFacts(raw), slot).facts.lateSession).toBe(true);
  });

  test("mocks, streaks, postponements and steps", () => {
    const raw = dayRaw({
      latestMock: { daysAgo: 3, score: 64 },
      streakRun: { active: 6, best: 6, gapBefore: 0 },
      tasksToday: [task({ postponed: true }), task({ postponed: true })],
      postponed7d: 4,
      stepsPassedToday: 1,
      readingsDoneToday: 2,
      reviewsOwed: 3,
    });
    const { facts, vars } = slotFacts(buildDayFacts(raw), slot);
    expect(facts.mockAgo).toBe("2-7");
    expect(facts.mockBand).toBe("60-70");
    expect(vars.mockScore).toBe("64");
    expect(facts.activeStreak).toBe("5-9");
    expect(facts.bestStreak).toBe(true);
    expect(facts.postponedToday).toBe("2+");
    expect(facts.postponed7d).toBe("3-4");
    expect(facts.stepPassedToday).toBe("1");
    expect(facts.readingsDone).toBe("2+");
    expect(facts.reviewsOwed).toBe("3+");
  });

  test("never mocked leaves mockBand absent", () => {
    const { facts } = slotFacts(buildDayFacts(dayRaw()), slot);
    expect(facts.mockAgo).toBe("never");
    expect(facts.mockBand).toBeUndefined();
  });

  test("state, week and mind", () => {
    const raw = dayRaw({ week: { plannedMin: 300, doneMin: 300 } });
    const { facts, vars } = slotFacts(buildDayFacts(raw), slot);
    expect(facts.weekRatio).toBe("0.9-1.1");
    expect(vars.weekPercent).toBe("100");
    expect(facts.mind).toBe("momentum");
    expect(facts.horizon).toBe("mid");
    expect(facts.dayShape).toBe("normal");
    expect(facts.behind).toBe("0");
    expect(facts.coverage).toBe("25-50");
    expect(facts.coachTone).toBe("standard");
  });

  test("nothing done by the nudge reads as drifting", () => {
    const { facts } = slotFacts(buildDayFacts(dayRaw()), { ...slot, key: "N_FIRST", slot: "nudge", sendIndex: 1, hour: 20, minute: 0 });
    expect(facts.family).toBe("F3");
    expect(facts.slot).toBe("nudge");
    expect(facts.mind).toBe("drifting");
  });

  test("extra slots collapse and callbacks get the earlier time", () => {
    const { facts, vars } = slotFacts(buildDayFacts(dayRaw()), {
      ...slot, key: "X_BEHIND_1", slot: "extra-2", sendIndex: 2, hour: 14, minute: 0, earlier: { hour: 6, minute: 30 },
    });
    expect(facts.slot).toBe("extra");
    expect(facts.timeBand).toBe("afternoon");
    expect(vars.earlierSlot).toBe("this morning");
    expect(vars.earlierSlotTime).toBe("half six");
  });

  test("name comes from the base vars, never an email", () => {
    const { vars } = slotFacts(buildDayFacts(dayRaw()), slot);
    expect(vars.name).toBe("Ana");
  });
});

describe("streakRun", () => {
  const all = () => true;
  const s = (...d: string[]) => new Set(d);
  test("counts back from today, or from yesterday before today's first session", () => {
    expect(streakRun(s("2027-01-02", "2027-01-03", "2027-01-04"), all, "2027-01-04", "2027-01-01").active).toBe(3);
    expect(streakRun(s("2027-01-02", "2027-01-03"), all, "2027-01-04", "2027-01-01").active).toBe(2);
  });
  test("non-study days neither break nor extend the run", () => {
    const weekdays = (iso: string) => ![0, 6].includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
    // Fri 1st, weekend off, Mon 4th.
    expect(streakRun(s("2027-01-01", "2027-01-04"), weekdays, "2027-01-04", "2026-12-31").active).toBe(2);
  });
  test("best run and the gap before the current one", () => {
    const r = streakRun(s("2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-08"), all, "2027-01-08", "2027-01-01");
    expect(r).toEqual({ active: 1, best: 4, gapBefore: 3 });
  });
});
