"use client";

// Shared bits for the Cash page: payload types (see the API contract), money and schedule formatting.

import { errorText } from "@/lib/categories";
import { isHidden, MASK } from "@/lib/privacy";

export type ItemType = "income" | "bill" | "debt" | "save" | "invest";
export type Frequency = "weekly" | "biweekly" | "semimonthly" | "monthly" | "every_n_months" | "once";

export interface CashAccount {
  id: number; name: string; category: string; kind: "asset" | "liability" | string; balance: number; rate: number | null;
}
export interface CashItem {
  id: number; name: string; type: ItemType; amount: number; frequency: Frequency; interval: number | null;
  day: number | null; day2: number | null; start_date: string; end_date: string | null;
  category: string | null; account_id: number | null; varies: boolean | number; paused: boolean | number;
  note: string | null; monthly: number; next_date: string | null;
  account_name: string | null; account_balance: number | null;
  payoff: { months: number; date: string } | null;
}
export interface ToInvest { account_id: number; name: string; balance: number; last_deposit: string | null; snoozed: boolean }
export interface Upcoming { date: string; item_id: number; name: string; type: ItemType; amount: number; signed: number }
export interface RecentRow {
  id: number | string; date: string; kind: string; name: string; amount: number; signed: number;
  move_id: number | null; tx_id: number | null; symbol: string | null; qty: number | null;
}
export interface AutoRule { rule_id: number; symbol: string; amount: number; frequency: string; monthly: number; cash_account_id: number }
export interface CashPayload {
  setup: { account_id: number | null; since: string | null };
  cash: { id: number; name: string; balance: number } | null;
  accounts: CashAccount[];
  to_invest: ToInvest[];
  upcoming: Upcoming[];
  month: { income: number; bills: number; debt: number; save: number; invest: number; autoinvest: number; spending: number; left: number };
  month_end: number | null;
  items: CashItem[];
  autoinvest: AutoRule[];
  recent: RecentRow[];
}

// ── formatting ──

/** $1,575 or $12.40; minus sign is a real minus. Masked when balances are hidden. */
export function money(n: number, opts: { cents?: boolean } = {}): string {
  if (isHidden()) return MASK;
  const whole = !opts.cents && Math.abs(n - Math.round(n)) < 0.005;
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
  return `${n < 0 ? "−" : ""}$${s}`;
}
export const signedMoney = (n: number) => (isHidden() ? MASK : `${n > 0 ? "+" : ""}${money(n)}`);

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const weekdayLong = (i: number) => WEEKDAYS[i] ?? "Monday";
export const weekdayShort = (i: number) => (WEEKDAYS[i] ?? "Mon").slice(0, 3);

export const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
};
export const parseDay = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);
/** JS getDay (Sun=0) -> Mon=0 */
export const weekdayIdx = (iso: string) => (parseDay(iso).getDay() + 6) % 7;
/** "Thu, Oct 15" */
export const upcomingDate = (iso: string) =>
  parseDay(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

export function scheduleText(it: Pick<CashItem, "frequency" | "day" | "day2" | "interval" | "start_date">): string {
  const day = it.day ?? 1;
  switch (it.frequency) {
    case "weekly": return `Weekly on ${weekdayShort(day)}`;
    case "biweekly": return `Every other ${weekdayLong(day)}`;
    case "semimonthly": return `${ordinal(day)} and ${ordinal(it.day2 ?? 15)}`;
    case "monthly": return `Monthly on the ${ordinal(day)}`;
    case "every_n_months": return (it.interval ?? 1) <= 1 ? `Monthly on the ${ordinal(day)}` : `Every ${it.interval} months`;
    case "once": return `Once, ${parseDay(it.start_date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  }
}

export const apiError = (e: unknown) => errorText(e, "Couldn't save that. Check your connection and try again.");
