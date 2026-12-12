/* Coach dialogue network: the utterance ledger and once-per-plan milestones. */
/* Additive only. Both cascade with the plan. */

/* CreateTable */
CREATE TABLE "CoachUtterance" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "sendIndex" INTEGER NOT NULL,
    "dialogueKey" TEXT NOT NULL,
    "shape" TEXT NOT NULL,
    "fragmentIds" TEXT[],
    "mentions" TEXT[],
    "textHash" TEXT NOT NULL,
    "bankVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoachUtterance_pkey" PRIMARY KEY ("id")
);

/* CreateTable */
CREATE TABLE "CoachMilestone" (
    "planId" TEXT NOT NULL,
    "fragmentId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,

    CONSTRAINT "CoachMilestone_pkey" PRIMARY KEY ("planId","fragmentId")
);

/* CreateIndex */
CREATE INDEX "CoachUtterance_planId_localDate_idx" ON "CoachUtterance"("planId", "localDate");

/* CreateIndex */
CREATE UNIQUE INDEX "CoachUtterance_planId_localDate_slot_key" ON "CoachUtterance"("planId", "localDate", "slot");

/* AddForeignKey */
ALTER TABLE "CoachUtterance" ADD CONSTRAINT "CoachUtterance_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StudyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

/* AddForeignKey */
ALTER TABLE "CoachMilestone" ADD CONSTRAINT "CoachMilestone_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StudyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
