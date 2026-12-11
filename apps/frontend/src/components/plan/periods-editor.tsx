"use client";

import { Fragment, useEffect, useRef } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  MAX_NAME,
  MAX_PERIODS,
  formatHours,
  formatSigned,
  newPeriod,
  periodColor,
  periodLetter,
  validatePeriod,
} from "@/lib/periods";
import { WEEKDAYS, WEEKDAY_LABELS, type AvailabilityPeriod } from "@/lib/types";

const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LIMIT = 12;

// Dates are plain days: build local midnight so the picker never shows the day before.
const toLocal = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : undefined;
};

/**
 * Study periods: a dated change to the base week, per weekday, in half hours.
 * Controlled, the caller owns the draft and the save.
 */
export function PeriodsEditor({
  value,
  onChange,
  selectedId,
  onSelect,
  todayIso,
  disabled = false,
}: {
  value: AvailabilityPeriod[];
  onChange: (next: AvailabilityPeriod[]) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  todayIso: string;
  disabled?: boolean;
}) {
  const focusId = useRef<string | null>(null);
  const root = useRef<HTMLUListElement>(null);

  // A new row takes the cursor once it is in the DOM, so the name is typed straight away.
  useEffect(() => {
    if (!focusId.current) return;
    root.current?.querySelector<HTMLInputElement>(`[data-id="${focusId.current}"] input[data-name]`)?.focus();
    focusId.current = null;
  }, [value.length]);

  const patch = (id: string, next: Partial<AvailabilityPeriod>) =>
    onChange(value.map((p) => (p.id === id ? { ...p, ...next } : p)));

  function add() {
    const p = newPeriod(todayIso);
    focusId.current = p.id;
    onChange([...value, p]);
    onSelect(p.id);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold">Study periods</h3>
        <Button variant="outline" size="sm" onClick={add} disabled={disabled || value.length >= MAX_PERIODS}>
          <Plus aria-hidden /> Add period
        </Button>
      </div>
      <p className="text-muted-foreground text-[14px]">
        A period adds or removes hours per weekday on top of the base week, between two dates. Overlaps add up, and
        each day is held between 0 and 12 hours.
        {value.length >= MAX_PERIODS ? ` Up to ${MAX_PERIODS} periods.` : ""}
      </p>
      {value.length === 0 ? (
        <p className="text-muted-foreground text-[14px]">No periods yet. Add one for a heavy work stretch or a leave week.</p>
      ) : (
        <ul ref={root} className="flex flex-col gap-3">
          {value.map((p, i) => {
            const label = p.name.trim() || `Period ${periodLetter(i)}`;
            const error = validatePeriod(p);
            const selected = p.id === selectedId;
            return (
              <li
                key={p.id}
                data-id={p.id}
                style={{ "--pc": periodColor(i) } as React.CSSProperties}
                onFocusCapture={() => onSelect(p.id)}
                className={cn(
                  "border-border bg-background flex flex-col gap-3 rounded-sm border p-3",
                  selected && "outline-[var(--focus)] outline-2 outline-offset-1",
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={`Show period ${periodLetter(i)}, ${label}, on the calendar`}
                    onClick={() => onSelect(selected ? null : p.id)}
                    className="focus-visible:outline-ring size-8 shrink-0 bg-[var(--pc)] text-[14px] font-bold text-[var(--on-gate)] focus-visible:outline-2 focus-visible:outline-offset-2 max-md:size-11"
                  >
                    {periodLetter(i)}
                  </button>
                  <Input
                    data-name
                    aria-label={`Name of period ${periodLetter(i)}`}
                    aria-invalid={!p.name.trim() ? true : undefined}
                    placeholder="Period name"
                    value={p.name}
                    maxLength={MAX_NAME}
                    disabled={disabled}
                    onChange={(e) => patch(p.id, { name: e.target.value })}
                    className="min-w-0 flex-1 basis-40 font-semibold"
                  />
                  <div className="flex items-center gap-2">
                    {(["start", "end"] as const).map((k) => (
                      <Fragment key={k}>
                        {k === "end" ? <span className="text-muted-foreground text-[13px]">to</span> : null}
                        <label htmlFor={`${p.id}-${k}`} className="sr-only">
                          {k === "start" ? "From" : "To"}
                        </label>
                        <DatePicker
                          id={`${p.id}-${k}`}
                          className="w-[9.5rem] max-sm:w-[8.5rem]"
                          disabled={disabled}
                          value={toLocal(p[k])}
                          onChange={(d) => d && patch(p.id, { [k]: format(d, "yyyy-MM-dd") })}
                        />
                      </Fragment>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="icon"
                    className="max-md:size-11"
                    disabled={disabled}
                    aria-label={`Remove ${label}`}
                    onClick={() => {
                      if (selected) onSelect(null);
                      onChange(value.filter((x) => x.id !== p.id));
                    }}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>

                <div className="grid grid-cols-4 gap-x-3 gap-y-2 min-[420px]:grid-cols-7">
                  {WEEKDAYS.map((day, k) => {
                    const v = p.delta[day];
                    const set = (n: number) =>
                      patch(p.id, { delta: { ...p.delta, [day]: Math.max(-LIMIT, Math.min(LIMIT, n)) } });
                    const where = `${label}, ${WEEKDAY_LABELS[day]}`;
                    return (
                      <div key={day} role="group" aria-label={`${where} hours`} className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-muted-foreground text-center text-[12px]">{SHORT[k]}</span>
                        {/* One bordered unit per day, so neighbouring days' buttons never read as a pair. */}
                        <div className="border-border bg-background flex items-center justify-between gap-0.5 rounded-[4px] border p-0.5">
                          <StepButton label={`${where}, remove half an hour`} disabled={disabled || v <= -LIMIT} onClick={() => set(v - 0.5)}>
                            <Minus aria-hidden className="size-3.5" />
                          </StepButton>
                          <output
                            aria-label={v === 0 ? "No change" : `${v > 0 ? "Plus" : "Minus"} ${formatHours(Math.abs(v))} hours`}
                            className={cn(
                              "min-w-[4ch] whitespace-nowrap text-center text-[13px] tabular-nums",
                              v > 0 && "font-bold text-[var(--strong)]",
                              v < 0 && "font-bold text-[var(--alarm-ink)]",
                              v === 0 && "text-muted-foreground",
                            )}
                          >
                            {formatSigned(v)}
                          </output>
                          <StepButton label={`${where}, add half an hour`} disabled={disabled || v >= LIMIT} onClick={() => set(v + 0.5)}>
                            <Plus aria-hidden className="size-3.5" />
                          </StepButton>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {error ? (
                  <p role="alert" className="text-[12.5px] text-[var(--alarm-ink)]">
                    {error}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  // Visible box is 28px; padding-free touch target grows to 44px on coarse pointers.
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="hover:bg-accent focus-visible:outline-ring flex h-7 min-w-7 shrink-0 items-center justify-center rounded-sm border focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-40 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 max-[420px]:[@media(pointer:coarse)]:min-w-9"
    >
      {children}
    </button>
  );
}
