/** Test fixtures: a fragment builder and a synthetic bank big enough to simulate days. */

import { makeBank, type Bank } from "../bank.ts";
import { FAMILIES, type Family } from "../facts.ts";
import type { Fragment, Role } from "../schema.ts";

export function frag(p: Partial<Fragment> & { id: string; role: Role }): Fragment {
  return {
    family: ["F1"],
    tier: "filler",
    weight: 3,
    tone: ["dry"],
    criteria: [],
    mentions: [],
    text: `Text of ${p.id}.`,
    ...p,
  } as Fragment;
}

const WORDS = ["amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "harbour", "inlet", "juniper", "kestrel", "lark", "moss", "nettle", "orchid", "pebble", "quill", "rowan", "sorrel", "thistle", "umber", "vale", "willow", "yarrow"];
const L = WORDS.length;
const word = (i: number) => `${WORDS[i % L]} ${WORDS[Math.floor(i / L) % L]} ${WORDS[Math.floor(i / (L * L)) % L]}`;

/**
 * Every family, every role, enough fillers to cover twelve sends a day for a
 * week without the hard blocks running dry, plus a few contextual fragments
 * with mentions so the said-today rule has something to bite on.
 */
export function syntheticBank(scale = 1): Bank {
  const out: Fragment[] = [];
  let n = 0;
  const add = (family: Family, role: Role, count: number, extra: Partial<Fragment> = {}, tag = extra.form ?? "") => {
    for (let i = 0; i < count * scale; i++) {
      const id = `ex.${family.toLowerCase()}-${role.toLowerCase()}${tag ? `-${tag}` : ""}.${String(i).padStart(3, "0")}`;
      const text = role === "closer" || role === "suggestion" ? `Go ${word(n++)}.` : `${family} ${role} ${word(n++)}${extra.form === "question" ? "?" : "."}`;
      out.push(frag({ id, role, family: [family], tone: i % 3 === 0 ? ["dry", "warm"] : ["warm", "gentle"], text, ...extra }));
    }
  };
  for (const fam of FAMILIES) {
    add(fam, "subject", 100);
    add(fam, "opener", 70);
    add(fam, "opener", 20, { form: "question" });
    add(fam, "opener", 20, { form: "quote" });
    add(fam, "observation", 40);
    add(fam, "workAck", 40);
    add(fam, "insight", 40);
    add(fam, "suggestion", 30);
    add(fam, "closer", 30);
    add(fam, "callback", 20, { criteria: [{ fact: "saidShape.one-liner", op: "lte", value: "2" }] });
    add(fam, "observation", 6, {
      tier: "contextual",
      criteria: [{ fact: "weather", op: "eq", value: "rain" }],
      mentions: ["weather"],
    }, "rain");
  }
  return makeBank(out, "synthetic");
}
