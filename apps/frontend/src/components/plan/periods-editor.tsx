"use client";

import { useEffect, useRef } from "react";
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
                  selected && "outline-ring outline-2 outline-offset-1",
                )}
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={`Show period ${periodLetter(i)}, ${label}, on the calendar`}
                    onClick={() => onSelect(selected ? null : p.id)}
                    className="focus-visible:outline-ring size-8 shrink-0 bg-[var(--pc)] text-[14px] font-bold text-[var(--on-gate)] focus-visible:outline-2 focus-visible:outline-offset-2"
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
                    className="min-w-0 flex-1 font-semibold"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="max-md:h-11"
                    disabled={disabled}
                    aria-label={`Remove ${label}`}
                    onClick={() => {
                      if (selected) onSelect(null);
                      onChange(value.filter((x) => x.id !== p.id));
                    }}
                  >
                    Remove
                  </Button>
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {(["start", "end"] as const).map((k) => (
                    <div key={k} className="flex items-center gap-2">
                      <label htmlFor={`${p.id}-${k}`} className="text-muted-foreground text-[13px]">
                        {k === "start" ? "From" : "To"}
                      </label>
                      <DatePicker
                        id={`${p.id}-${k}`}
                        className="w-44"
                        disabled={disabled}
                        value={toLocal(p[k])}
                        onChange={(d) => d && patch(p.id, { [k]: format(d, "yyyy-MM-dd") })}
                      />
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1">
                  {WEEKDAYS.map((day, k) => {
                    const v = p.delta[day];
                    const set = (n: number) =>
                      patch(p.id, { delta: { ...p.delta, [day]: Math.max(-LIMIT, Math.min(LIMIT, n)) } });
                    return (
                      <div
                        key={day}
                        role="group"
                        aria-label={`${label}, ${WEEKDAY_LABELS[day]} hours`}
                        className="flex min-w-0 flex-col items-center gap-0.5"
                      >
                        <span className="text-muted-foreground text-[11.5px]">{SHORT[k]}</span>
                        <StepButton label="Add half an hour" disabled={disabled || v >= LIMIT} onClick={() => set(v + 0.5)}>
                          +
                        </StepButton>
                        <output
                          aria-label={v === 0 ? "No change" : `${v > 0 ? "Plus" : "Minus"} ${formatHours(Math.abs(v))} hours`}
                          className={cn(
                            "text-[14px] leading-7 tabular-nums",
                            v > 0 && "font-bold text-[var(--strong)]",
                            v < 0 && "font-bold text-[var(--alarm-ink)]",
                            v === 0 && "text-muted-foreground",
                          )}
                        >
                          {formatSigned(v)}
                        </output>
                        <StepButton label="Remove half an hour" disabled={disabled || v <= -LIMIT} onClick={() => set(v - 0.5)}>
                          {"−"}
                        </StepButton>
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
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" className="max-md:h-11" onClick={add} disabled={disabled || value.length >= MAX_PERIODS}>
          Add period
        </Button>
        {value.length >= MAX_PERIODS ? (
          <span className="text-muted-foreground text-[13px]">Up to {MAX_PERIODS} periods.</span>
        ) : null}
      </div>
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
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="border-input bg-card hover:bg-accent focus-visible:outline-ring h-8 w-full min-w-0 rounded-sm border text-[15px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-40 md:h-7"
    >
      {children}
    </button>
  );
}
