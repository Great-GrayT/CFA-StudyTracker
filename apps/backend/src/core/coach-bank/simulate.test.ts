import { describe, expect, test } from "vitest";
import { frag, syntheticBank } from "./__fixtures__/fragments.ts";
import { makeBank } from "./bank.ts";
import { simulate } from "./simulate.ts";

describe("simulate (quick mode, CI)", () => {
  test("a well-stocked bank sends 50 users x 30 days x 12 sends with no rule broken", () => {
    const rep = simulate(syntheticBank(), { users: 50, days: 30, sends: 12, seed: 1 });
    // Slots whose keys cannot fire on a day (rest, eve, exam day) stay silent.
    expect(rep.sends).toBeLessThanOrEqual(50 * 30 * 12);
    expect(rep.sends).toBeGreaterThan(50 * 30 * 6);
    expect(rep.composed).toBe(rep.sends);
    expect(rep.violations).toEqual({
      "compose-error": 0, "same-day-fragment": 0, "same-day-text": 0, "text-hash-30d": 0, "fact-twice": 0, "shape-cap": 0, "shape-repeat": 0,
    });
    expect(rep.median).toBeGreaterThan(0);
  }, 60_000);

  test("a thin bank is caught repeating within a day and reports dead fragments", () => {
    const thin = syntheticBank().fragments.filter((f) => !/\.(0[1-9]\d|[1-9]\d\d)$/.test(f.id) && !/\.00[2-9]$/.test(f.id));
    const unreachable = frag({ id: "ex.never.001", role: "insight", family: ["F1"], criteria: [{ fact: "hasCity", op: "eq", value: true }, { fact: "hasCity", op: "eq", value: false }] });
    const rep = simulate(makeBank([...thin, unreachable], "thin"), { users: 3, days: 3, sends: 12 });
    expect(rep.violations["same-day-fragment"]).toBeGreaterThan(0);
    expect(rep.examples.length).toBeGreaterThan(0);
    expect(rep.dead).toContain("ex.never.001");
  });

  test("is deterministic", () => {
    const a = simulate(syntheticBank(), { users: 2, days: 5, sends: 12, seed: 3 });
    const b = simulate(syntheticBank(), { users: 2, days: 5, sends: 12, seed: 3 });
    expect([...a.uses]).toEqual([...b.uses]);
  });
});
