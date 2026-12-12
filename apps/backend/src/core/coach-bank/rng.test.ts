import { describe, expect, test } from "vitest";
import { fnv1a, mulberry32, seedFor } from "./rng.ts";

describe("fnv1a", () => {
  test("matches the published 32-bit FNV-1a vectors", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
    expect(fnv1a("foobar")).toBe(0xbf9cf968);
  });
});

describe("mulberry32", () => {
  test("same seed gives the same stream, in [0, 1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  test("different seeds diverge", () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });
});

describe("seedFor", () => {
  test("hashes planId | localDate | slot | sendIndex | bankVersion", () => {
    expect(seedFor({ planId: "p", localDate: "2027-01-04", slot: "nudge", sendIndex: 2, bankVersion: "v1" })).toBe(
      fnv1a("p|2027-01-04|nudge|2|v1"),
    );
  });

  test("two plans on one date get different seeds", () => {
    const base = { localDate: "2027-01-04", slot: "prescription", sendIndex: 0, bankVersion: "v1" };
    expect(seedFor({ ...base, planId: "a" })).not.toBe(seedFor({ ...base, planId: "b" }));
  });
});
