/** In-memory bank: fragments indexed by (family, role) and id. Pure. */

import type { Family } from "./facts.ts";
import type { Fragment, Role } from "./schema.ts";

export type Bank = {
  version: string;
  fragments: readonly Fragment[];
  byId: ReadonlyMap<string, Fragment>;
  byFamilyRole: ReadonlyMap<string, readonly Fragment[]>;
};

const cell = (family: string, role: Role) => `${family}|${role}`;

export function makeBank(fragments: readonly Fragment[], version: string): Bank {
  const byId = new Map<string, Fragment>();
  const byFamilyRole = new Map<string, Fragment[]>();
  for (const f of fragments) {
    byId.set(f.id, f);
    for (const fam of f.family) {
      const k = cell(fam, f.role);
      const list = byFamilyRole.get(k) ?? [];
      list.push(f);
      byFamilyRole.set(k, list);
    }
  }
  return { version, fragments, byId, byFamilyRole };
}

export function fragmentsFor(bank: Bank, family: Family | string, role: Role): readonly Fragment[] {
  return bank.byFamilyRole.get(cell(family, role)) ?? [];
}
