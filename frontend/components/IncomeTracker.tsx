"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fmtCents, isHidden } from "@/lib/privacy";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import { Empty } from "./ui";

interface Payer {
  symbol: string; qty: number; annual: number; yield_pct: number | null; per_share: number; freq: number;
  last_ex: string; next_est: string | null; note: string; accounts: string[];
}
interface Income { annual: number; monthly_avg: number; holdings: Payer[]; by_month: { month: string; amount: number }[] }

const FREQ: Record<number, string> = { 1: "Yearly", 2: "Twice a year", 4: "Quarterly", 12: "Monthly" };
const short = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });

/** Twelve months side by side, each paying month with its amount on top, so nothing needs a hover to read. */
function Year({ months }: { months: Income["by_month"] }) {
  const top = Math.max(...months.map((m) => m.amount), 1);
  const crowded = months.filter((m) => m.amount > 0).length > 6;
  const at = (m: string) => new Date(`${m}-15T12:00:00`);
  return (
    <ol className="flex gap-1 px-4 pt-5 pb-1" aria-label="Expected dividends by month">
      {months.map((m, i) => {
        const pays = m.amount >= 0.5, name = at(m.month).toLocaleDateString("en-US", { month: "long", year: "numeric" });
        const amt = isHidden() ? "" : crowded ? String(Math.round(m.amount)) : `$${Math.round(m.amount).toLocaleString("en-US")}`;
        return (
          <li key={m.month} className="flex-1 min-w-0 flex flex-col items-center" aria-label={`${name}: ${pays ? (isHidden() ? "hidden" : fmtCents(m.amount)) : "nothing expected"}`}>
            <span aria-hidden className="h-[104px] w-full flex flex-col items-center justify-end">
              {pays && <span className="mb-1 text-caption font-semibold tabular-nums text-txt whitespace-nowrap">{amt}</span>}
              <span className={`w-full max-w-10 rounded-t-[4px] ${pays ? "bg-up" : "bg-edge"}`} style={{ height: pays ? Math.max(6, (m.amount / top) * 78) : 2 }} />
            </span>
            <span aria-hidden className={`mt-1.5 text-caption ${pays ? "text-txt" : "text-faint"}`}>
              <span className="sm:hidden">{at(m.month).toLocaleDateString("en-US", { month: "narrow" })}</span>
              <span className="hidden sm:inline">{at(m.month).toLocaleDateString("en-US", { month: "short" })}</span>
            </span>
            {(i === 0 || m.month.endsWith("-01")) && <span aria-hidden className="text-caption text-faint tabular-nums">{m.month.slice(2, 4) && `’${m.month.slice(2, 4)}`}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** Dividends: trailing-12-month payouts × shares held now, projected on the same schedule. */
export default function IncomeTracker() {
  const [d, setD] = useState<Income | null>(null);
  const [err, setErr] = useState(false);
  const load = () => { setErr(false); api.get<Income>("/api/income").then(setD).catch(() => setErr(true)); };
  useEffect(load, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">Next 12 months</span>
        <span className="text-note text-dim">Estimated</span>
      </div>
      {!d ? (
        err ? <Empty retry={load}>Couldn&apos;t load your dividends.</Empty>
          : <div className="p-4 space-y-3"><Skeleton className="h-10 w-48" /><Skeleton className="h-28" /></div>
      ) : !d.holdings.length ? (
        <Empty>None of your stocks or funds have paid a dividend in the past year.</Empty>
      ) : (
        <>
          <StatRow className="grid-cols-2">
            <StatTile label="A year" value={fmtCents(d.annual)} />
            <StatTile label="A month, on average" value={fmtCents(d.monthly_avg)} />
          </StatRow>
          <Year months={d.by_month} />
          <div className="mt-3 border-t border-edge divide-y divide-edge">
            {d.holdings.map((h) => (
              <div key={h.symbol} className="flex items-center gap-3 px-4 min-h-[56px] py-2 text-note">
                <div className="min-w-0 flex-1">
                  <div className="text-body font-bold text-txt">{h.symbol}</div>
                  <div className="text-note text-dim truncate">
                    {FREQ[h.freq] ?? `${h.freq} times a year`} · {h.next_est ? `next about ${short(h.next_est)}` : `last ${short(h.last_ex)}`}
                    {h.accounts.length > 0 && ` · ${h.accounts.join(", ")}`}
                  </div>
                </div>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="block text-body font-semibold text-txt">{fmtCents(h.annual)}</span>
                  <span className="block text-note text-dim">{h.yield_pct != null ? `${h.yield_pct.toFixed(2)}% yield` : "a year"}</span>
                </span>
              </div>
            ))}
          </div>
          <p className="px-4 py-3 border-t border-edge text-note text-dim leading-relaxed">
            Based on the last 12 months of payouts × the shares you hold now. Payout dates are projected from past ones.
            In retirement accounts dividends are usually reinvested automatically.
          </p>
        </>
      )}
    </section>
  );
}
