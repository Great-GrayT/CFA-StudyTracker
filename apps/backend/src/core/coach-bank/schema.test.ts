import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_KEYS } from "../lines/types.ts";
import {
  FAMILIES,
  FAMILY_KEYS,
  evaluateCriteria,
  isSatisfiable,
  validateCriteria,
  validateCriterion,
  type Criterion,
} from "./facts.ts";
import { ALLOWED_VARS, LENGTH_LIMITS, SLICES, bankFileSchema, fragmentSchema, shapesForRole } from "./schema.ts";

const base = {
  id: "s09.ack.q-accuracy.017",
  role: "workAck",
  family: ["F3", "F4"],
  tier: "contextual",
  weight: 4,
  tone: ["dry"],
  criteria: [{ fact: "qToday", op: "gte", value: "10-29" }],
  mentions: ["qToday"],
  text: "{qToday} questions. Suspicious.",
};

describe("fragmentSchema", () => {
  it("accepts the spec-shaped fragment", () => {
    expect(fragmentSchema.safeParse(base).success).toBe(true);
  });

  it.each([
    ["unknown role", { role: "greeting" }],
    ["weight out of range", { weight: 10 }],
    ["empty family", { family: [] }],
    ["repeated tone", { tone: ["dry", "dry"] }],
    ["bad id", { id: "S09 ack" }],
    ["extra field", { colour: "red" }],
    ["unknown shape", { shapes: ["haiku"] }],
  ])("rejects %s", (_label, patch) => {
    expect(fragmentSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });

  it("defaults criteria and mentions to empty", () => {
    const { criteria: _c, mentions: _m, ...rest } = base;
    const parsed = fragmentSchema.parse(rest);
    expect(parsed.criteria).toEqual([]);
    expect(parsed.mentions).toEqual([]);
  });

  it("bank file needs a known slice", () => {
    expect(bankFileSchema.safeParse({ slice: "s09", fragments: [base] }).success).toBe(true);
    expect(bankFileSchema.safeParse({ slice: "s13", fragments: [base] }).success).toBe(false);
    expect(bankFileSchema.safeParse({ slice: "s09", fragments: [] }).success).toBe(false);
  });
});

describe("static tables", () => {
  it("families partition every dialogue key exactly once", () => {
    const all = FAMILIES.flatMap((f) => FAMILY_KEYS[f]);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...ALL_KEYS].sort());
  });

  it("bans {name} by leaving it off the allowed list", () => {
    expect(ALLOWED_VARS).not.toContain("name");
  });

  it("close-field roles fit the 40 char button", () => {
    expect(LENGTH_LIMITS.closer).toBe(40);
    expect(LENGTH_LIMITS.suggestion).toBe(40);
  });

  it("shape placement matches the spec table", () => {
    expect(shapesForRole("observation").sort()).toEqual(["question", "reflection"]);
    expect(shapesForRole("callback")).toEqual(["callback"]);
    expect(shapesForRole("suggestion").sort()).toEqual(["micro-task", "question", "two-things"]);
  });

  it("slices s01 to s12 all exist", () => {
    expect(Object.keys(SLICES)).toHaveLength(12);
  });
});

describe("criteria against the fact catalogue", () => {
  const c = (fact: string, op: Criterion["op"], value?: Criterion["value"]): Criterion => ({ fact, op, value });

  it.each([
    [c("accTrend", "eq", "lift")],
    [c("coverage", "gte", "50-75")],
    [c("weather", "in", ["rain", "storm"])],
    [c("hasCity", "eq", true)],
    [c("accTrend", "absent")],
    [c("said.weather", "eq", false)],
    [c("saidShape.question", "gte", "1")],
  ])("accepts %o", (crit) => {
    expect(validateCriterion(crit)).toEqual([]);
  });

  it.each([
    ["unknown fact", c("mood", "eq", "x")],
    ["bad bucket", c("accTrend", "eq", "up")],
    ["gte on enum", c("season", "gte", "spring")],
    ["string bool", c("hasCity", "eq", "true")],
    ["absent on required", c("season", "absent")],
    ["absent with value", c("temp", "absent", "cold")],
    ["in with one value", c("season", "in", ["spring"])],
    ["family in criteria", c("family", "eq", "F1")],
    ["said on unmentionable", c("said.mind", "eq", true)],
  ])("rejects %s", (_label, crit) => {
    expect(validateCriterion(crit).length).toBeGreaterThan(0);
  });

  it("flags contradictions", () => {
    expect(validateCriteria([c("streak", "gte", "serious"), c("streak", "lte", "slip")])).toHaveLength(1);
    expect(validateCriteria([c("weekend", "eq", true), c("weekday", "eq", "tue")])).toHaveLength(1);
  });

  it("knows a key outside the family is unreachable", () => {
    expect(isSatisfiable([c("key", "eq", "D_DONE")], "F4")).toBe(true);
    expect(isSatisfiable([c("key", "eq", "D_DONE")], "F1")).toBe(false);
    expect(isSatisfiable([c("slot", "eq", "debrief")], "F1")).toBe(false);
  });

  it("evaluates vectors", () => {
    const crit = [c("accToday", "gte", "70-80"), c("weather", "eq", "rain"), c("temp", "absent")];
    expect(evaluateCriteria(crit, { accToday: "80+", weather: ["cold", "rain"] })).toBe(true);
    expect(evaluateCriteria(crit, { accToday: "60-70", weather: ["rain"] })).toBe(false);
    expect(evaluateCriteria(crit, { accToday: "80+", weather: ["rain"], temp: "cold" })).toBe(false);
    expect(evaluateCriteria([c("hasCity", "eq", true)], { hasCity: true })).toBe(true);
  });

  it("the worked example file parses", () => {
    const json = JSON.parse(readFileSync(join(__dirname, "bank", "example.json"), "utf8"));
    expect(bankFileSchema.safeParse(json).success).toBe(true);
  });
});
