export type StaleCandidate = {
  step: number | null; part: string | null; status: string; frozen: boolean; date: Date;
  actualMinutes: number | null; logEntryId: string | null; timerStartedAt: Date | null; readingIds: string[];
};

/**
 * A step 1 task generated before parts existed: pending, untouched, still ahead, no part, for a
 * module whose catalogue now splits step 1. The next replan replaces it with part tasks. Worked
 * tasks are real work and never stale.
 */
export function isStaleStep1(t: StaleCandidate, today: Date, modulesWithParts: Set<string>): boolean {
  return t.step === 1 && t.part === null && t.status === "pending" && !t.frozen
    && t.date >= today && t.actualMinutes === null && t.logEntryId === null && t.timerStartedAt === null
    && t.readingIds.some((id) => modulesWithParts.has(id));
}
