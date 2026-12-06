"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Check, Circle, RefreshCw, Send, X } from "lucide-react";
import type { BotTrade, BotStats } from "@/lib/types";
import { api, fmtPrice, timeAgo } from "@/lib/api";
import { Metric } from "@/components/SimBot";

const sign = (n: number) => (n > 0 ? "+" : "");

function pctFrom(entry: number | null, price: number, dir: "long" | "short") {
  if (!entry) return null;
  return ((price - entry) / entry) * 100 * (dir === "long" ? 1 : -1);
}

function StatusChip({ t }: { t: BotTrade }) {
  if (t.status === "open") return <span className="text-[10px] font-bold tracking-wide text-amber">OPEN</span>;
  if (t.status === "pending") return <span className="text-[10px] font-bold tracking-wide text-dim">WAITING FOR FILL</span>;
  if (t.status === "cancelled") return <span className="text-[10px] font-bold tracking-wide text-faint">CANCELLED</span>;
  const won = (t.pnl_usdt ?? 0) > 0;
  const why = t.exit_reason === "stop" ? "stopped" : t.exit_reason === "targets" ? "all targets" : "closed";
  return (
    <span className={`text-[10px] font-bold tracking-wide ${won ? "text-up" : "text-down"}`}>
      {why.toUpperCase()} @ {fmtPrice(t.exit_price)}
    </span>
  );
}

function TradeCard({ t }: { t: BotTrade }) {
  const entry = t.avg_entry ?? t.entries[0]?.price ?? null;
  const moved = t.initial_stop != null && t.stop !== t.initial_stop;
  const pnlTone = t.move_pct > 0 ? "text-up" : t.move_pct < 0 ? "text-down" : "text-txt";
  const live = t.status === "open" || t.status === "pending";
  const dcas = t.entries.slice(1);
  const last = t.events[t.events.length - 1];

  return (
    <li className="border-t border-edge px-3 py-3 space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-bold text-txt">{t.symbol}</span>
        <span className={`text-[11px] font-bold ${t.direction === "long" ? "text-up" : "text-down"}`}>
          {t.direction.toUpperCase()}
        </span>
        <span className="text-[10px] text-faint border border-edge2 rounded px-1">{t.mode}</span>
        <StatusChip t={t} />
        <span className="ml-auto text-[11px] text-faint">{timeAgo(t.closed_at || t.opened_at || t.created_at)}</span>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-[11px]">
        <div>
          <dt className="text-faint">Avg entry</dt>
          <dd className="tabular-nums text-txt">{fmtPrice(entry)}</dd>
        </div>
        <div>
          <dt className="text-faint">Stop</dt>
          <dd className="tabular-nums text-txt">
            {fmtPrice(t.stop)}
            {moved && <span className="block text-faint text-[10px]">was {fmtPrice(t.initial_stop)}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-faint">Risk · lev</dt>
          <dd className="tabular-nums text-txt">
            {moved && live ? "moved" : `${t.risk_pct.toFixed(2)}%`} · {t.leverage}x
          </dd>
        </div>
      </dl>

      <ol className="flex flex-wrap gap-1.5" aria-label="Targets">
        {t.targets.map((x) => {
          const pct = pctFrom(entry, x.price, t.direction);
          return (
            <li key={x.label}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[11px] tabular-nums ${
                  x.hit ? "border-up/50 bg-up/10 text-txt" : "border-edge text-dim"
                }`}>
              {x.hit ? <Check size={11} className="text-up" aria-hidden /> : <Circle size={9} className="text-faint" aria-hidden />}
              <span className="font-bold">{x.label}</span>
              <span>{fmtPrice(x.price)}</span>
              {pct != null && <span className="text-faint">{sign(pct)}{pct.toFixed(1)}%</span>}
              <span className="sr-only">{x.hit ? "hit" : "not hit"}</span>
            </li>
          );
        })}
      </ol>

      {dcas.length > 0 && (
        <p className="text-[11px] text-faint tabular-nums">
          {dcas.map((d) => (
            <span key={d.label} className="mr-3 inline-flex items-center gap-1">
              {d.filled ? <Check size={10} className="text-up" aria-hidden /> : d.cancelled ? <X size={10} aria-hidden /> : null}
              {d.label} {fmtPrice(d.price)} {d.filled ? "filled" : d.cancelled ? "cancelled" : "waiting"}
            </span>
          ))}
        </p>
      )}

      <p className="text-[12px] tabular-nums">
        <span className={`font-bold ${pnlTone}`}>{sign(t.move_pct)}{t.move_pct.toFixed(2)}%</span>
        <span className="text-dim"> move · </span>
        <span className={`font-bold ${pnlTone}`}>{sign(t.margin_pct)}{t.margin_pct.toFixed(1)}%</span>
        <span className="text-dim"> on margin · {sign(t.r_multiple)}{t.r_multiple.toFixed(2)}R · {t.targets_hit}/{t.targets.length} targets</span>
        {live && <span className="text-faint"> (open part at last update)</span>}
      </p>

      {last && <p className="text-[11px] text-faint">{last.text}</p>}
    </li>
  );
}

type Unit = "usd" | "r";
interface Point { ts: number; total: number; trade: number; label: string }

const fmtVal = (n: number, unit: Unit) =>
  unit === "usd" ? `${n < 0 ? "−" : n > 0 ? "+" : ""}$${Math.abs(n).toFixed(2)}` : `${sign(n)}${n.toFixed(2)}R`;

const fmtDay = (ts: number) => new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function PnlTip({ active, payload, unit }: { active?: boolean; payload?: { payload: Point }[]; unit: Unit }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="rounded-lg border border-edge2 bg-panel2 px-2.5 py-1.5 text-[11px] shadow-lg">
      <p className="font-bold tabular-nums text-txt">{fmtVal(p.total, unit)} <span className="font-normal text-dim">total</span></p>
      {p.label && (
        <p className="tabular-nums text-dim">
          {p.label} <span className={p.trade >= 0 ? "text-up" : "text-down"}>{fmtVal(p.trade, unit)}</span>
        </p>
      )}
      <p className="text-faint">{new Date(p.ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
    </div>
  );
}

/** Running total of closed trades, one step per trade, in $ or R. */
function PnlChart({ trades }: { trades: BotTrade[] }) {
  const [unit, setUnit] = useState<Unit>("usd");
  const points = useMemo(() => {
    const closed = trades
      .filter((t) => t.status === "closed" && t.closed_at)
      .sort((a, b) => a.closed_at!.localeCompare(b.closed_at!));
    if (!closed.length) return [];
    const first = closed[0];
    const out: Point[] = [{ ts: new Date(first.opened_at || first.created_at).getTime(), total: 0, trade: 0, label: "" }];
    let total = 0;
    for (const t of closed) {
      const v = unit === "usd" ? t.pnl_usdt ?? 0 : t.r_multiple ?? 0;
      total += v;
      out.push({ ts: new Date(t.closed_at!).getTime(), total: Math.round(total * 100) / 100, trade: v,
                 label: `${t.symbol} ${t.direction}` });
    }
    return out;
  }, [trades, unit]);

  if (points.length < 2) return null;
  const last = points[points.length - 1].total;
  const n = points.length - 1;

  return (
    <div className="border-b border-edge px-3 pt-3 pb-2">
      <div className="flex items-center gap-2">
        <div>
          <p className="text-[10px] uppercase tracking-wide text-faint">P&amp;L over time · closed trades</p>
          <p className={`text-lg font-bold tabular-nums ${last >= 0 ? "text-up" : "text-down"}`}>{fmtVal(last, unit)}</p>
        </div>
        <div role="group" aria-label="Show P&L in" className="ml-auto flex rounded-lg border border-edge p-0.5">
          {(["usd", "r"] as Unit[]).map((u) => (
            <button key={u} onClick={() => setUnit(u)} aria-pressed={unit === u}
                    className={`min-h-10 min-w-10 rounded-md px-3 text-[12px] font-bold focus-visible:outline-2 focus-visible:outline-cyan ${
                      unit === u ? "bg-panel2 text-txt" : "text-dim hover:text-txt"}`}>
              {u === "usd" ? "$" : "R"}
            </button>
          ))}
        </div>
      </div>
      <div className="h-[170px] w-full" role="img"
           aria-label={`Running P&L over ${n} closed trade${n === 1 ? "" : "s"}, now ${fmtVal(last, unit)}. Each trade is listed below.`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 10, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--color-edge)" strokeOpacity={0.6} />
            <XAxis dataKey="ts" type="number" scale="time" domain={["dataMin", "dataMax"]}
                   tickFormatter={fmtDay} minTickGap={40} tickLine={false} axisLine={false}
                   tick={{ fontSize: 10, fill: "var(--color-faint)" }} />
            <YAxis width={unit === "usd" ? 48 : 36} tickLine={false} axisLine={false}
                   tick={{ fontSize: 10, fill: "var(--color-faint)" }}
                   tickFormatter={(v: number) => (unit === "usd" ? `$${v}` : `${v}R`)} />
            <ReferenceLine y={0} stroke="var(--color-edge2)" strokeWidth={1.5} />
            <Tooltip content={<PnlTip unit={unit} />}
                     cursor={{ stroke: "var(--color-dim)", strokeWidth: 1, strokeDasharray: "3 3" }} />
            <Line type="stepAfter" dataKey="total" stroke="var(--color-cyan)" strokeWidth={2} isAnimationActive={false}
                  dot={(props: { cx?: number; cy?: number; index?: number; payload?: Point }) => {
                    const { cx, cy, index, payload } = props;
                    if (!index || cx == null || cy == null || !payload) return <g key={`d${index}`} />;
                    return <circle key={`d${index}`} cx={cx} cy={cy} r={4} strokeWidth={2}
                                   stroke="var(--color-panel)" fill={payload.trade >= 0 ? "var(--color-up)" : "var(--color-down)"} />;
                  }}
                  activeDot={{ r: 6, stroke: "var(--color-panel)", strokeWidth: 2, fill: "var(--color-cyan)" }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export default function SignalBot() {
  const [stats, setStats] = useState<BotStats | null>(null);
  const [trades, setTrades] = useState<BotTrade[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([api.get<BotStats>("/api/bot/stats"), api.get<BotTrade[]>("/api/bot/trades")])
      .then(([s, t]) => { setStats(s); setTrades(t); setError(false); })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <Send size={14} /> Signal Bot
          <span className="panel-sub text-[10px] text-faint font-medium ml-1">Discord signals traded from Telegram</span>
        </span>
        <button className="btn !py-1.5 !px-2" onClick={load} disabled={loading} aria-label="Refresh signal bot trades">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {stats && stats.closed + stats.open > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-6 divide-x divide-edge border-b border-edge">
          <Metric label="Net R" value={`${sign(stats.total_r)}${stats.total_r}R`} tone={stats.total_r >= 0 ? "up" : "down"} />
          <Metric label="Per trade" value={`${sign(stats.expectancy_r)}${stats.expectancy_r}R`} tone={stats.expectancy_r >= 0 ? "up" : "down"} />
          <Metric label="Win rate" value={stats.closed ? `${stats.win_rate}%` : "—"} />
          <Metric label="Record" value={`${stats.wins}W/${stats.losses}L`} />
          <Metric label="P&L" value={`${sign(stats.pnl_usdt)}$${Math.abs(stats.pnl_usdt).toFixed(2)}`} tone={stats.pnl_usdt >= 0 ? "up" : "down"} />
          <Metric label="Open" value={String(stats.open)} />
        </div>
      )}

      <PnlChart trades={trades} />

      {error && trades.length === 0 ? (
        <p className="px-3 py-6 text-center text-[12px] text-dim">Couldn&apos;t load the bot&apos;s trades. Check the backend is running, then refresh.</p>
      ) : trades.length === 0 ? (
        <p className="px-3 py-6 text-center text-[12px] text-dim">
          {loading ? "Loading…" : "No bot trades yet. Send a signal screenshot to the bot on Telegram and confirm it — the trade shows up here."}
        </p>
      ) : (
        <ul className="max-h-[560px] overflow-auto -mt-px">
          {trades.map((t) => <TradeCard key={t.id} t={t} />)}
        </ul>
      )}

      <p className="px-3 py-2 text-[10px] text-faint border-t border-edge">
        Each target closes an equal slice. Move is weighted across the slices against the average entry; margin % is move × leverage.
        Setup: <code>signal_bot/README.md</code>.
      </p>
    </section>
  );
}
