import { describe, expect, test } from "vitest";
import { inferMind, type MindInput } from "./mind.ts";

const base: MindInput = {
  confToday: "mid",
  noteTone: "none",
  mockAgo: "never",
  postponedToday: "0",
  postponed7d: "0",
  accToday: "few",
  last3Ratio: 1,
  lateDaysOfLast3: 0,
  minutesDoneRaw: 60,
  activeStreak: "0",
  gapBeforeStreak: 0,
  infeasible: false,
  dayShape: "normal",
  behind: "0",
  streak: "on-track",
  minutesRatio: "some",
  atOrAfterNudge: false,
  yesterdayRatio: "most",
  weekRatio: "0.5-0.9",
};

const cases: Array<[string, Partial<MindInput>, string]> = [
  ["dip with low confidence is frustration", { accTrend: "dip", confToday: "low" }, "frustration"],
  ["dip alone is not frustration", { accTrend: "dip" }, "steady"],
  ["a negative note is frustration", { noteTone: "negative" }, "frustration"],
  ["a fresh low mock is frustration", { mockAgo: "1", mockBand: "<60" }, "frustration"],
  ["an older low mock is not", { mockAgo: "2-7", mockBand: "<60" }, "steady"],
  ["two postponements and low accuracy is frustration", { postponedToday: "2+", accToday: "<60" }, "frustration"],
  ["heavy three days and a dip is fatigue", { last3Ratio: 1.3, accTrend: "dip" }, "fatigue"],
  ["heavy three days and low confidence is fatigue", { last3Ratio: 1.5, confToday: "low" }, "fatigue"],
  ["heavy three days alone is not fatigue", { last3Ratio: 1.5 }, "steady"],
  ["late sessions on two of three days is fatigue", { lateDaysOfLast3: 2 }, "fatigue"],
  ["over four hours today is fatigue", { minutesDoneRaw: 241 }, "fatigue"],
  ["a new streak after a gap is recovery", { activeStreak: "1-2", gapBeforeStreak: 2 }, "recovery"],
  ["a new streak after one missed day is not", { activeStreak: "1-2", gapBeforeStreak: 1 }, "steady"],
  ["infeasible is overloaded", { infeasible: true }, "overloaded"],
  ["heavy day while behind is overloaded", { dayShape: "heavy", behind: "3-6" }, "overloaded"],
  ["heavy day while slightly behind is not", { dayShape: "heavy", behind: "1-2" }, "steady"],
  ["five postponements in a week is overloaded", { postponed7d: "5+" }, "overloaded"],
  ["three postponements in a week is drifting", { postponed7d: "3-4" }, "drifting"],
  ["a drifting streak band is drifting", { streak: "serious" }, "drifting"],
  ["nothing done by the nudge is drifting", { minutesRatio: "none", atOrAfterNudge: true }, "drifting"],
  ["nothing done by the nudge on a rest day is not", { minutesRatio: "none", atOrAfterNudge: true, dayShape: "rest" }, "steady"],
  ["nothing done in the morning is not", { minutesRatio: "none" }, "steady"],
  ["streak, full yesterday and high accuracy is flow", { activeStreak: "3-4", yesterdayRatio: "full", accToday: "80+" }, "flow"],
  ["streak, over yesterday and a lift is flow", { activeStreak: "5-9", yesterdayRatio: "over", accTrend: "lift" }, "flow"],
  ["a long streak is momentum", { activeStreak: "5-9" }, "momentum"],
  ["a full week is momentum", { weekRatio: "0.9-1.1" }, "momentum"],
  ["nothing special is steady", {}, "steady"],
  ["frustration outranks fatigue", { noteTone: "negative", minutesDoneRaw: 300 }, "frustration"],
  ["fatigue outranks overloaded", { minutesDoneRaw: 300, infeasible: true }, "fatigue"],
];

describe("inferMind", () => {
  test.each(cases)("%s", (_name, patch, want) => {
    expect(inferMind({ ...base, ...patch })).toBe(want);
  });
});
