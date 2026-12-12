/**
 * Inferred behaviour state (`mind`). Spec "Inferred state": the first true rule
 * in a fixed order wins. Behaviour only; copy never names the state.
 */

import { FACT_BY_NAME } from "./facts.ts";

export const MINDS = ["frustration", "fatigue", "recovery", "overloaded", "drifting", "flow", "momentum", "steady"] as const;
export type Mind = (typeof MINDS)[number];

/** Minds that force softer shapes and a smaller ask. */
export const SOFT_MINDS: readonly Mind[] = ["frustration", "fatigue", "overloaded"];

export type MindInput = {
  accTrend?: string;
  confToday: string;
  noteTone: string;
  mockAgo: string;
  mockBand?: string;
  postponedToday: string;
  postponed7d: string;
  accToday: string;
  /** Last 3 days' minutes done over planned; null when nothing was planned. */
  last3Ratio: number | null;
  /** Of the last 3 study days, how many started after the nudge hour. */
  lateDaysOfLast3: number;
  minutesDoneRaw: number;
  activeStreak: string;
  /** Missed study days right before the current active streak. */
  gapBeforeStreak: number;
  infeasible: boolean;
  dayShape: string;
  behind: string;
  streak: string;
  minutesRatio: string;
  /** This send is the nudge or later. */
  atOrAfterNudge: boolean;
  /** minutesRatio bucket for yesterday. */
  yesterdayRatio: string;
  weekRatio: string;
};

/** Bucket order from the fact registry, so thresholds move with the registry. */
function atLeast(fact: string, value: string | undefined, bucket: string): boolean {
  if (value === undefined) return false;
  const order = FACT_BY_NAME.get(fact)!.values;
  const i = order.indexOf(value);
  return i >= 0 && i >= order.indexOf(bucket);
}

export function inferMind(m: MindInput): Mind {
  if (
    (m.accTrend === "dip" && m.confToday === "low") ||
    m.noteTone === "negative" ||
    ((m.mockAgo === "0" || m.mockAgo === "1") && m.mockBand === "<60") ||
    (m.postponedToday === "2+" && m.accToday === "<60")
  ) return "frustration";

  if (
    (m.last3Ratio !== null && m.last3Ratio >= 1.3 && (m.accTrend === "dip" || m.confToday === "low")) ||
    m.lateDaysOfLast3 >= 2 ||
    m.minutesDoneRaw > 240
  ) return "fatigue";

  if (m.activeStreak === "1-2" && m.gapBeforeStreak >= 2) return "recovery";

  if (m.infeasible || (m.dayShape === "heavy" && atLeast("behind", m.behind, "3-6")) || m.postponed7d === "5+") {
    return "overloaded";
  }

  if (
    atLeast("postponed7d", m.postponed7d, "3-4") ||
    ["drifting", "serious", "crisis"].includes(m.streak) ||
    (m.minutesRatio === "none" && m.atOrAfterNudge && m.dayShape !== "rest")
  ) return "drifting";

  if (
    atLeast("activeStreak", m.activeStreak, "3-4") &&
    (m.yesterdayRatio === "full" || m.yesterdayRatio === "over") &&
    (m.accToday === "80+" || m.accTrend === "lift")
  ) return "flow";

  if (atLeast("activeStreak", m.activeStreak, "5-9") || atLeast("weekRatio", m.weekRatio, "0.9-1.1")) return "momentum";

  return "steady";
}
