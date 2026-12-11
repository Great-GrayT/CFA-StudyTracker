"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { RegionError } from "@/components/states/region-states";
import { PlannerSettings } from "@/components/planner-settings";
import { api, ApiError, messageForStatus } from "@/lib/api";
import { useHolidays, usePlanPackages } from "@/lib/hooks";
import { startOfUTCDay, toISODate } from "@/lib/pace";
import { invalidateAfterSetup } from "@/lib/plan-invalidation";
import { totals, validatePeriod } from "@/lib/periods";
import { WEEKDAYS, type AvailabilityPeriod, type Plan, type WeeklyAvailability, type PackageRole } from "@/lib/types";
import { useOnline } from "@/hooks/use-online";
import { ExamDateEditor } from "./exam-date-editor";
import { HolidaysEditor } from "./holidays-editor";
import { HoursEditor } from "./hours-editor";
import { PackagesEditor, type PackageDraft } from "./packages-editor";
import { PriorWorkForm } from "./prior-work-form";
import { PeriodCalendar } from "./period-calendar";
import { PeriodsEditor } from "./periods-editor";
import { PriorityEditor } from "./priority-editor";

const hoursFmt = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const sameRoles = (a: PackageRole[], b: PackageRole[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * Every input that shapes the plan, one column of sections.
 *
 * Each section saves its own edit. Drafts (hours, packages, prior work) are
 * held here until Save, and every successful save runs invalidateAfterSetup,
 * so Campaign, Calendar and Today never disagree with what was just saved.
 */
export function SetupTab({ plan }: { plan: Plan }) {
  const qc = useQueryClient();
  const online = useOnline();
  const planId = plan.id;

  const holidays = useHolidays(planId);
  const planPackages = usePlanPackages(planId);

  const [hoursDraft, setHoursDraft] = useState<WeeklyAvailability | null>(null);
  const [packagesDraft, setPackagesDraft] = useState<PackageDraft[] | null>(null);
  const [periodsDraft, setPeriodsDraft] = useState<AvailabilityPeriod[] | null>(null);
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);
  const [saving, setSaving] = useState<"hours" | "periods" | "packages" | null>(null);

  const hours = hoursDraft ?? plan.weeklyAvailability;
  const weeklyTotal = WEEKDAYS.reduce((sum, day) => sum + (hours[day] ?? 0), 0);
  const hoursDirty = hoursDraft !== null && WEEKDAYS.some((d) => hoursDraft[d] !== plan.weeklyAvailability[d]);

  const savedPeriods = plan.availabilityPeriods ?? [];
  const periods = periodsDraft ?? savedPeriods;
  const periodsDirty = periodsDraft !== null && JSON.stringify(periodsDraft) !== JSON.stringify(savedPeriods);
  const periodsInvalid = periods.some((p) => validatePeriod(p) !== null);
  const todayIso = useMemo(() => toISODate(startOfUTCDay(new Date())), []);

  // Same day-by-day sum as the period calendar, so the line and the calendar totals agree.
  const weeksLeft = useMemo(() => {
    if (!holidays.data) return null;
    const exam = toISODate(startOfUTCDay(new Date(plan.examDate)));
    return totals(todayIso, exam, hours, periods, holidays.data).withPeriods;
  }, [hours, periods, plan.examDate, holidays.data, todayIso]);

  const savedPackages: PackageDraft[] = (planPackages.data ?? []).map((p) => ({
    packageId: p.packageId,
    roles: p.roles,
  }));
  const packages = packagesDraft ?? savedPackages;
  const packagesDirty =
    packagesDraft !== null &&
    (packagesDraft.length !== savedPackages.length ||
      packagesDraft.some((d) => {
        const s = savedPackages.find((x) => x.packageId === d.packageId);
        return !s || !sameRoles(s.roles, d.roles);
      }));

  async function run(kind: "hours" | "periods" | "packages", task: () => Promise<void>, failure: string) {
    setSaving(kind);
    try {
      await task();
      await invalidateAfterSetup(qc, planId);
    } catch (err) {
      toast.error(err instanceof ApiError ? messageForStatus(err.status) : failure);
    } finally {
      setSaving(null);
    }
  }

  function saveHours() {
    if (!hoursDraft) return;
    void run(
      "hours",
      async () => {
        await api.patch(`plans/${planId}`, { weeklyAvailability: hoursDraft });
        toast.success("Hours saved. Pace updated.");
        setHoursDraft(null);
      },
      "Failed to save hours.",
    );
  }

  function savePeriods() {
    if (!periodsDraft || periodsInvalid) return;
    void run(
      "periods",
      async () => {
        await api.patch(`plans/${planId}`, { availabilityPeriods: periodsDraft });
        toast.success("Study periods saved. Pace updated.");
        setPeriodsDraft(null);
      },
      "Failed to save study periods.",
    );
  }

  function savePackages() {
    if (!packagesDraft) return;
    void run(
      "packages",
      async () => {
        const kept = new Set(packagesDraft.map((d) => d.packageId));
        for (const s of savedPackages) {
          if (!kept.has(s.packageId)) await api.del(`plans/${planId}/packages/${s.packageId}`);
        }
        for (const d of packagesDraft) {
          const s = savedPackages.find((x) => x.packageId === d.packageId);
          if (!s || !sameRoles(s.roles, d.roles)) {
            await api.post(`plans/${planId}/packages`, { packageId: d.packageId, roles: d.roles });
          }
        }
        toast.success("Packages saved.");
        setPackagesDraft(null);
        await planPackages.refetch();
      },
      "Failed to save packages.",
    );
  }

  return (
    <div className="flex flex-col">
      <Section title="Exam date">
        <ExamDateEditor plan={plan} />
      </Section>

      <Section
        title="Weekly hours"
        aside={<span className="tabular-nums text-muted-foreground text-[13px]">{weeklyTotal} h a week</span>}
      >
        <HoursEditor
          value={hours}
          disabled={saving !== null}
          onChange={(next) => setHoursDraft(next)}
        />
        <p className="text-[14px] text-muted-foreground">
          {weeksLeft === null ? (
            "Working out what is left before the exam."
          ) : (
            <>
              {weeklyTotal} hours a week leaves about{" "}
              <span className="text-foreground tabular-nums">{hoursFmt.format(weeksLeft)}</span> hours before the exam.
            </>
          )}
        </p>
        {hoursDirty ? (
          <SaveBar
            label="Save hours"
            saving={saving === "hours"}
            disabled={saving !== null && saving !== "hours"}
            onSave={saveHours}
            onCancel={() => setHoursDraft(null)}
          />
        ) : null}

        <div className="border-border mt-2 flex flex-col gap-3 border-t pt-6">
          <h3 className="text-[14px] font-semibold">Study periods</h3>
          <p className="text-muted-foreground text-[13px]">
            Each period adds or removes hours per weekday, on top of the base week, between two dates. Overlapping
            periods add up, and each day is held between 0 and 12 hours.
          </p>
          <div className="grid items-start gap-8 md:grid-cols-[minmax(0,410px)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <PeriodsEditor
                value={periods}
                disabled={saving !== null}
                todayIso={todayIso}
                selectedId={selectedPeriod}
                onSelect={setSelectedPeriod}
                onChange={(next) => setPeriodsDraft(next)}
              />
              {periodsDirty ? (
                <SaveBar
                  label="Save study periods"
                  saving={saving === "periods"}
                  disabled={periodsInvalid || (saving !== null && saving !== "periods")}
                  onSave={savePeriods}
                  onCancel={() => setPeriodsDraft(null)}
                  note={periodsInvalid ? "Fix the periods marked above to save." : undefined}
                />
              ) : null}
            </div>
            <div className="min-w-0">
              <PeriodCalendar
                weekly={hours}
                periods={periods}
                holidays={holidays.data ?? []}
                todayIso={todayIso}
                examIso={plan.examDate.slice(0, 10)}
                selectedId={selectedPeriod}
                onSelect={setSelectedPeriod}
              />
            </div>
          </div>
        </div>
      </Section>

      <Section title="Holidays">
        <HolidaysEditor planId={planId} />
      </Section>

      <Section title="Packages">
        {planPackages.isPending ? (
          <Skeleton aria-label="Loading packages" className="h-24 w-full rounded-none" />
        ) : planPackages.error && !planPackages.data ? (
          <RegionError error={planPackages.error} online={online} onRetry={() => void planPackages.refetch()} />
        ) : (
          <>
            <PackagesEditor
              selected={packages}
              disabled={saving !== null}
              onChange={(next) => setPackagesDraft(next)}
            />
            {packagesDirty ? (
              <SaveBar
                label="Save packages"
                saving={saving === "packages"}
                disabled={saving !== null && saving !== "packages"}
                onSave={savePackages}
                onCancel={() => setPackagesDraft(null)}
              />
            ) : null}
          </>
        )}
      </Section>

      <Section title="Package priority">
        <PriorityEditor planId={planId} />
      </Section>

      {/* Owns its own heading and saves on each change, so it sits outside Section. */}
      <div className="border-border border-t py-8">
        <PlannerSettings plan={plan} onSaved={() => void invalidateAfterSetup(qc, planId)} />
      </div>

      <div className="border-border border-t py-8">
        <PriorWorkForm plan={plan} onSaved={() => void invalidateAfterSetup(qc, planId)} />
      </div>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = `setup-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="border-border flex flex-col gap-4 border-t py-8 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={id} className="text-[16px] font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function SaveBar({
  label,
  saving,
  disabled,
  onSave,
  onCancel,
  note,
}: {
  label: string;
  saving: boolean;
  disabled: boolean;
  onSave: () => void;
  onCancel: () => void;
  note?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button onClick={onSave} disabled={saving || disabled}>
          {saving ? "Saving" : label}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
      {note ? <p className="text-muted-foreground text-[13px]">{note}</p> : null}
    </div>
  );
}
