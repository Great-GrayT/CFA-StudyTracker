import type { Projection } from "./types";

type Fit = Projection["fit"];
type Hol = Projection["holidays"][number];

/** ok: fits. warn: cannot fit and not yet consented. below-pass: consented, kept as a badge. */
export function fitState(fit: Fit, accepted: boolean): "ok" | "warn" | "below-pass" {
  if (fit.feasible && !fit.belowPass) return "ok";
  return accepted ? "below-pass" : "warn";
}

const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (iso: string) => dayFmt.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

/** The ladder steps already taken: crash pace. Holidays are never given up automatically. */
export function fitNotes(fit: Fit): string[] {
  return fit.crash > 1 ? [`Planned at ${Number(fit.crash.toFixed(2))}x pace`] : [];
}

/** "24 Dec to 1 Jan, 5 Jan" for the holidays the planner suggests studying through. */
export function releaseText(ids: string[], holidays: Hol[]): string {
  return ids
    .map((id) => holidays.find((x) => x.id === id))
    .filter((h): h is Hol => !!h)
    .map((h) => (h.start.slice(0, 10) === h.end.slice(0, 10) ? day(h.start) : `${day(h.start)} to ${day(h.end)}`))
    .join(", ");
}
