/**
 * Deterministic randomness for the selector: same (plan, date, slot, send,
 * bank) gives the same message in tests, preview and retries.
 */

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type SeedParts = { planId: string; localDate: string; slot: string; sendIndex: number; bankVersion: string };

export function seedFor(p: SeedParts): number {
  return fnv1a(`${p.planId}|${p.localDate}|${p.slot}|${p.sendIndex}|${p.bankVersion}`);
}
