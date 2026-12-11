import { describe, expect, test } from "vitest";
import {
  dayBreakdown,
  hoursOn,
  newPeriod,
  periodsCovering,
  totals,
  validatePeriod,
} from "./periods";
import type { AvailabilityPeriod, Holiday, WeeklyAvailability } from "./types";

const weekly: WeeklyAvailability = { mon: 2.5, tue: 2.5, wed: 2.5, thu: 2.5, fri: 2.5, sat: 5, sun: 2.5 };
const zero: WeeklyAvailability = { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 };
const mk = (id: string, start: string, end: string, delta: Partial<WeeklyAvailability>): AvailabilityPeriod => ({
  id,
  name: id,
  start,
  end,
  delta: { ...zero, ...delta },
});
// 2027-01-05 is a Tuesday.
const yearEnd = mk("Year-end at work", "2026-12-15", "2027-01-02", { mon: -1.5, tue: -1.5 });
const leave = mk("Leave", "2027-01-04", "2027-01-10", { mon: 3, tue: 3 });
const hol = (a: string, b: string): Holiday => ({ id: "h", startDate: a, endDate: b, note: null, released: false });

describe("hoursOn", () => {
  test("base only with no periods", () => {
    expect(hoursOn("2027-01-05", weekly, [])).toBe(2.5);
    expect(hoursOn("2027-01-09", weekly, [])).toBe(5);
  });
  test("range is inclusive at both ends", () => {
    expect(hoursOn("2026-12-15", weekly, [yearEnd])).toBe(1); // Tue
    expect(hoursOn("2027-01-02", weekly, [yearEnd])).toBe(5); // Sat, delta 0
    expect(hoursOn("2026-12-14", weekly, [yearEnd])).toBe(2.5);
    expect(hoursOn("2027-01-04", weekly, [yearEnd])).toBe(2.5);
  });
  test("overlaps stack", () => {
    const a = mk("a", "2027-01-04", "2027-01-10", { tue: 2 });
    const b = mk("b", "2027-01-05", "2027-01-05", { tue: 1.5 });
    expect(hoursOn("2027-01-05", weekly, [a, b])).toBe(6);
  });
  test("clamps to 0..12", () => {
    expect(hoursOn("2027-01-05", weekly, [mk("x", "2027-01-05", "2027-01-05", { tue: -12 })])).toBe(0);
    expect(hoursOn("2027-01-05", weekly, [mk("x", "2027-01-05", "2027-01-05", { tue: 12 })])).toBe(12);
  });
});

describe("periodsCovering", () => {
  test("returns only periods whose range holds the date", () => {
    expect(periodsCovering("2027-01-05", [yearEnd, leave]).map((p) => p.id)).toEqual(["Leave"]);
    expect(periodsCovering("2025-01-01", [yearEnd, leave])).toEqual([]);
  });
});

describe("newPeriod", () => {
  test("covers the next 14 days at plus one each day", () => {
    const p = newPeriod("2026-12-11");
    expect(p.start).toBe("2026-12-11");
    expect(p.end).toBe("2026-12-24");
    expect(Object.values(p.delta)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(p.id.length).toBeGreaterThan(0);
    expect(p.name).toBe("");
  });
});

describe("validatePeriod", () => {
  const ok = mk("ok", "2027-01-01", "2027-01-02", {});
  test("accepts a good period", () => expect(validatePeriod(ok)).toBeNull());
  test("name required", () => expect(validatePeriod({ ...ok, name: "  " })).toMatch(/name/i));
  test("name at most 60", () => expect(validatePeriod({ ...ok, name: "x".repeat(61) })).toMatch(/60/));
  test("end before start", () => expect(validatePeriod({ ...ok, end: "2026-12-31" })).toMatch(/end/i));
  test("delta range", () => {
    expect(validatePeriod({ ...ok, delta: { ...zero, mon: 12.5 } })).toMatch(/12/);
    expect(validatePeriod({ ...ok, delta: { ...zero, mon: 0.3 } })).toMatch(/half/i);
  });
  test("bad dates", () => expect(validatePeriod({ ...ok, start: "" })).toMatch(/date/i));
});

describe("dayBreakdown", () => {
  test("lists parts and total", () => {
    const b = dayBreakdown("2026-12-15", weekly, [yearEnd], []);
    expect(b).toEqual({ base: 2.5, parts: [{ name: "Year-end at work", delta: -1.5 }], holiday: false, total: 1 });
  });
  test("holiday is zero with no parts", () => {
    const b = dayBreakdown("2026-12-15", weekly, [yearEnd], [hol("2026-12-14", "2026-12-16")]);
    expect(b).toEqual({ base: 2.5, parts: [], holiday: true, total: 0 });
  });
  test("zero deltas are not parts", () => {
    expect(dayBreakdown("2027-01-02", weekly, [yearEnd], []).parts).toEqual([]);
  });
});

describe("totals", () => {
  test("from inclusive, to exclusive, holidays off both sides", () => {
    // Mon 2027-01-04 .. Sun 2027-01-10 base = 2.5*5+5+2.5 = 20
    const t = totals("2027-01-04", "2027-01-11", weekly, [leave], []);
    expect(t.baseOnly).toBe(20);
    expect(t.withPeriods).toBe(26);
    const h = totals("2027-01-04", "2027-01-11", weekly, [leave], [hol("2027-01-04", "2027-01-05")]);
    expect(h.baseOnly).toBe(15);
    expect(h.withPeriods).toBe(15);
  });
});
