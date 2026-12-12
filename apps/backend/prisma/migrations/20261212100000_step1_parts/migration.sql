-- AlterTable
ALTER TABLE "PlanTask" ADD COLUMN IF NOT EXISTS "part" TEXT;
-- No backfill: a legacy single read task has no part and keeps crediting the whole step 1 in
-- the engine, which fills the parts in order, so finished and half-done modules stay correct.

-- AlterTable
ALTER TABLE "StepDeclaration" ADD COLUMN IF NOT EXISTS "parts" TEXT[] DEFAULT ARRAY[]::TEXT[];
