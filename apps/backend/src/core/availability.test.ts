import { describe, expect, test } from "vitest";
import { hoursOn, parsePeriods, type AvailabilityPeriod } from "./availability";

const weekly = { mon: 2, tue: 2, wed: 2, thu: 2, fri: 2, sat: 4, sun: 0 };
const zero = { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 };
const p = (start: string, end: string, delta: Partial<typeof zero>, id = "p"): AvailabilityPeriod => ({
  id, name: id, start, end, delta: { ...zero, ...delta },
});

describe("hoursOn", () => {
  test("no periods returns the base weekday (2026-12-14 is a Monday, UTC)", () => {
    expect(hoursOn("2026-12-14", weekly, [])).toBe(2);
    expect(hoursOn("2026-12-13", weekly, [])).toBe(0);
    expect(hoursOn("2026-12-12", weekly, [])).toBe(4);
  });
  test("positive delta applies only on the matching weekday inside the range, ends inclusive", () => {
    const per = [p("2026-12-14", "2026-12-21", { mon: 3 })];
    expect(hoursOn("2026-12-14", weekly, per)).toBe(5);
    expect(hoursOn("2026-12-21", weekly, per)).toBe(5);
    expect(hoursOn("2026-12-28", weekly, per)).toBe(2);
    expect(hoursOn("2026-12-13", weekly, per)).toBe(0);
    expect(hoursOn("2026-12-15", weekly, per)).toBe(2);
  });
  test("negative delta subtracts and overlapping periods stack", () => {
    const per = [p("2026-12-14", "2026-12-20", { mon: -1 }, "a"), p("2026-12-14", "2026-12-16", { mon: 2.5 }, "b")];
    expect(hoursOn("2026-12-14", weekly, per)).toBe(3.5);
  });
  test("clamps to 0 and 12", () => {
    expect(hoursOn("2026-12-14", weekly, [p("2026-12-14", "2026-12-14", { mon: -12 })])).toBe(0);
    expect(hoursOn("2026-12-14", weekly, [p("2026-12-14", "2026-12-14", { mon: 12 })])).toBe(12);
  });
});

describe("parsePeriods", () => {
  test("invalid input yields an empty list", () => {
    expect(parsePeriods(null)).toEqual([]);
    expect(parsePeriods("x")).toEqual([]);
    expect(parsePeriods([{ id: "a" }])).toEqual([]);
  });
  test("valid periods pass through", () => {
    const per = [p("2026-12-14", "2026-12-20", { mon: 1 })];
    expect(parsePeriods(per)).toEqual(per);
  });
});
