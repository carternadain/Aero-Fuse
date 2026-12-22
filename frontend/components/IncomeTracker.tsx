"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { api } from "@/lib/api";
import { fmtCents, isHidden } from "@/lib/privacy";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import { Empty } from "./ui";
import { CalendarClock } from "lucide-react";

interface Payer {
  symbol: string; qty: number; annual: number; yield_pct: number | null; per_share: number; freq: number;
  last_ex: string; next_est: string | null; note: string; accounts: string[];
}
interface Income { annual: number; monthly_avg: number; holdings: Payer[]; by_month: { month: string; amount: number }[] }

const FREQ: Record<number, string> = { 1: "Yearly", 2: "Twice a year", 4: "Quarterly", 12: "Monthly" };
const short = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });

/** Dividends: trailing-12-month payouts × shares held now, projected on the same schedule. */
export default function IncomeTracker() {
  const [d, setD] = useState<Income | null>(null);
  const [err, setErr] = useState(false);
  const load = () => { setErr(false); api.get<Income>("/api/income").then(setD).catch(() => setErr(true)); };
  useEffect(load, []);

  const bars = (d?.by_month ?? []).map((m) => ({
    ...m, label: new Date(m.month + "-15").toLocaleDateString([], { month: "short" }).slice(0, 3),
  }));

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><CalendarClock size={14} />Next 12 months</span>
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
          <div className="h-[130px] mt-4 px-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} margin={{ top: 4, bottom: 0, left: 0, right: 0 }}>
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--color-faint)", fontSize: 12 }} interval={bars.length > 6 ? 1 : 0} />
                <Tooltip cursor={{ fill: "var(--color-panel2)" }}
                         contentStyle={{ background: "var(--color-panel)", border: "1px solid var(--color-edge2)", borderRadius: 8, fontSize: 12 }}
                         formatter={(v) => [isHidden() ? "•••" : fmtCents(Number(v)), "Expected"]} labelStyle={{ color: "var(--color-dim)" }} />
                <Bar dataKey="amount" fill="var(--color-cyan)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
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
