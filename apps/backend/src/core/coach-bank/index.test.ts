import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { coachBankEnabled, COACH_BANK_DEFAULT, getCoachBank, loadBankFrom, resetCoachBankCache } from "./index.ts";

const FIX = join(process.cwd(), "src", "core", "coach-bank", "__fixtures__");

describe("loadBankFrom", () => {
  test("a valid bank loads with a stable version", () => {
    const a = loadBankFrom(join(FIX, "bank-ok"));
    const b = loadBankFrom(join(FIX, "bank-ok"));
    expect(a.status).toBe("ok");
    if (a.status !== "ok" || b.status !== "ok") return;
    expect(a.bank.fragments.length).toBe(50);
    expect(a.bank.version).toMatch(/^[0-9a-f]{8}$/);
    expect(a.bank.version).toBe(b.bank.version);
  });

  test("a bank with a script-critic error is refused", () => {
    const r = loadBankFrom(join(FIX, "bank-bad"));
    expect(r.status).toBe("invalid");
  });

  test("an empty or missing directory is empty or invalid, never a throw", () => {
    const dir = mkdtempSync(join(tmpdir(), "coach-bank-"));
    try {
      expect(loadBankFrom(dir).status).toBe("empty");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(loadBankFrom(join(FIX, "does-not-exist")).status).toBe("invalid");
  });
});

describe("getCoachBank", () => {
  afterEach(() => {
    delete process.env.COACH_BANK_DIR;
    resetCoachBankCache();
  });

  test("reads COACH_BANK_DIR and caches until reset", () => {
    process.env.COACH_BANK_DIR = join(FIX, "bank-ok");
    const first = getCoachBank();
    expect(first.status).toBe("ok");
    expect(getCoachBank()).toBe(first);
    resetCoachBankCache();
    expect(getCoachBank()).not.toBe(first);
  });
});

describe("coachBankEnabled", () => {
  test("a boolean in tuning wins, anything else is the default", () => {
    expect(coachBankEnabled({ coachBank: true })).toBe(true);
    expect(coachBankEnabled({ coachBank: false })).toBe(false);
    expect(coachBankEnabled({ coachBank: "yes" })).toBe(COACH_BANK_DEFAULT);
    expect(coachBankEnabled(null)).toBe(COACH_BANK_DEFAULT);
  });
});
