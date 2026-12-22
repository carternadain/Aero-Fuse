"use client";

// What you hold of one thing, added up across accounts: worth, gain, today, and its share of your holdings.
// The same four numbers on the ticker page and the option page.

import { fmtPct } from "@/lib/api";
import type { LiveHolding } from "@/lib/live";
import { fmtCents, fmtQty, isHidden } from "@/lib/privacy";
import StatTile, { StatRow } from "./StatTile";

const signed = (v: number) => `${v >= 0.005 ? "+" : v <= -0.005 ? "−" : ""}${fmtCents(Math.abs(v))}`;

/** Every lot of one holding as a single position. */
export function sumUp(lots: LiveHolding[]) {
  const priced = lots.some((h) => h.value != null); // no price right now: show a dash, not $0.00
  const qty = lots.reduce((t, h) => t + h.qty, 0);
  const value = priced ? lots.reduce((t, h) => t + (h.value ?? 0), 0) : null;
  const cost = lots.length && lots.every((h) => h.cost_basis) ? lots.reduce((t, h) => t + h.qty * h.cost_basis! * h.multiplier, 0) : null;
  const pct = lots.find((h) => h.change_1d != null)?.change_1d ?? null;
  return {
    qty, value, cost,
    gain: cost != null && value != null ? value - cost : null,
    today: pct != null && value != null ? value - value / (1 + pct / 100) : null,
    todayPct: pct,
  };
}

export default function Position({ lots, all, children }: {
  lots: LiveHolding[];
  /** everything you hold, for the share */
  all: LiveHolding[];
  /** extra lines under the numbers */
  children?: React.ReactNode;
}) {
  const { qty, value, cost, gain, today, todayPct } = sumUp(lots);
  const total = all.reduce((t, h) => t + (h.value ?? 0), 0);
  const { kind, symbol } = lots[0];
  const one = qty === 1;
  const unit = kind === "option" ? (one ? "contract" : "contracts") : kind === "crypto" ? symbol : one ? "share" : "shares";
  const gainPct = gain != null && cost ? fmtPct((gain / cost) * 100) : null;
  return (
    <section className="px-4 mt-5" aria-label="Your position">
      <h3 className="text-head font-bold text-txt mb-2">Your position</h3>
      <div className="rounded-xl border border-edge overflow-hidden">
        <StatRow className="border-b-0">
          <StatTile label="Worth" value={value == null ? "—" : fmtCents(value)} note={`${fmtQty(qty)} ${unit}`} />
          {gain != null && gainPct ? (
            <StatTile label={gain >= 0 ? "You're up" : "You're down"} tone={gain >= 0 ? "up" : "down"}
                      value={isHidden() ? gainPct : fmtCents(Math.abs(gain))} note={isHidden() ? undefined : gainPct} />
          ) : <StatTile label="Gain" value="—" note={cost == null ? "No cost saved" : undefined} />}
          <StatTile label="Today" tone={today == null || Math.abs(today) < 0.005 ? undefined : today > 0 ? "up" : "down"}
                    value={today == null ? "—" : isHidden() ? fmtPct(todayPct ?? 0) : signed(today)} />
          <StatTile label="Of your holdings" value={total && value != null ? `${((value / total) * 100).toFixed(1)}%` : "—"} />
        </StatRow>
      </div>
      <dl className="mt-2 divide-y divide-edge text-body">
        {children}
        {lots.length > 1
          ? lots.map((h) => <Line key={h.id} k={h.label || "No account"} v={<>{fmtQty(h.qty)} · {h.value == null ? "—" : fmtCents(h.value)}</>} />)
          : lots[0].label && <Line k="Account" v={lots[0].label} />}
        {lots.filter((h) => h.note).slice(0, 1).map((h) => <Line key="note" k="Stands in for" v={h.note} />)}
      </dl>
    </section>
  );
}

export function Line({ k, v, tone }: { k: string; v: React.ReactNode; tone?: string }) {
  return (
    <div className="py-2.5 flex justify-between gap-3">
      <dt className="text-dim">{k}</dt>
      <dd className={`tabular-nums font-semibold text-right ${tone ?? "text-txt"}`}>{v}</dd>
    </div>
  );
}
