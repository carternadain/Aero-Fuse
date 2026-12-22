import type { NavTarget, TickerTarget } from "./bus";

/** What /api/ahead returns: everything planned or expected, in date order. */
export type AheadKind = "in" | "out" | "move" | "expiry" | "earnings" | "dividend" | "economy";
export interface AheadEvent {
  date: string; kind: AheadKind; title: string;
  amount?: number;   // dollars involved, always positive
  signed?: number;   // what it does to the cash account
  approx?: boolean;
  go?: NavTarget; ticker?: TickerTarget;
}
export interface Ahead {
  start: string; days: number; events: AheadEvent[];
  cash: { name: string; balance: number; walk: { low: number; low_date: string | null; end: number } | null } | null;
  spending: number; left: number; savings: number;
}

const DAY = 86_400_000;
const noon = (iso: string) => new Date(`${iso}T12:00:00`);
export const addDays = (iso: string, n: number) => {
  const d = new Date(noon(iso).getTime() + n * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const daysBetween = (a: string, b: string) => Math.round((noon(b).getTime() - noon(a).getTime()) / DAY);

/** "today", "tomorrow", "on Friday", "on Jan 5" */
export function whenWords(iso: string, today: string): string {
  const n = daysBetween(today, iso);
  if (n <= 0) return "today";
  if (n === 1) return "tomorrow";
  if (n < 7) return `on ${noon(iso).toLocaleDateString("en-US", { weekday: "long" })}`;
  return `on ${noon(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

export interface CashDay { date: string; cash: number }

/** Your cash at the end of each coming day: what's planned, less an even share of everyday spending. */
export function cashPath(a: Ahead): CashDay[] {
  if (!a.cash) return [];
  const by = new Map<string, number>();
  for (const e of a.events) if (e.signed) by.set(e.date, (by.get(e.date) ?? 0) + e.signed);
  const daily = a.spending / 30.4;
  let run = a.cash.balance;
  return Array.from({ length: a.days }, (_, i) => {
    const date = addDays(a.start, i);
    run += (by.get(date) ?? 0) - (i ? daily : 0);
    return { date, cash: run };
  });
}

export interface Verdict {
  tone: "yes" | "tight" | "no";
  low: CashDay;            // the lowest day if you buy it today
  from: string | null;     // the first day you could buy it without running out, when today isn't it
}

/** Can the cash account take this today, and if not, when? "Tight" is under a week of everyday spending left. */
export function afford(path: CashDay[], price: number, spending: number): Verdict {
  const low = path.reduce((m, d) => (d.cash < m.cash ? d : m), path[0]);
  const after = { date: low.date, cash: low.cash - price };
  if (after.cash >= 0) return { tone: after.cash >= Math.max(100, spending / 4.3) ? "yes" : "tight", low: after, from: null };
  let ahead = Infinity, from: string | null = null;
  for (let i = path.length - 1; i > 0; i--) {
    ahead = Math.min(ahead, path[i].cash);
    if (ahead - price >= 0) from = path[i].date; else break;
  }
  return { tone: "no", low: after, from };
}
