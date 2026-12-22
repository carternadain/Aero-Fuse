"use client";

import { useEffect, useState } from "react";
import { Bot, RefreshCw } from "lucide-react";
import type { SimStats, SimTrade } from "@/lib/types";
import Metric, { StatRow } from "./StatTile";
import { api, fmtPrice, sentence, timeAgo, fmtPct } from "@/lib/api";

export default function SimBot() {
  const [stats, setStats] = useState<SimStats | null>(null);
  const [trades, setTrades] = useState<SimTrade[]>([]);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    Promise.all([
      api.get<SimStats>("/api/sim/stats"),
      api.get<SimTrade[]>("/api/sim/trades"),
    ])
      .then(([s, t]) => { setStats(s); setTrades(t); })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <Bot size={14} /> Paper bot
          <span className="panel-sub text-caption text-faint font-medium ml-1">practice money only</span>
        </span>
        <button className="btn !py-1.5 !px-2" onClick={load} disabled={loading} title="Refresh">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {stats && (
        <StatRow className="sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="Net R" value={`${stats.total_r > 0 ? "+" : ""}${stats.total_r}R`} tone={!stats.total_r ? undefined : stats.total_r >= 0 ? "up" : "down"} />
          <Metric label="Expectancy" value={`${stats.expectancy_r > 0 ? "+" : ""}${stats.expectancy_r}R`} tone={!stats.expectancy_r ? undefined : stats.expectancy_r >= 0 ? "up" : "down"} />
          <Metric label="Win rate" value={stats.closed ? `${stats.win_rate}%` : "—"} tone={!stats.closed ? undefined : stats.win_rate >= 50 ? "up" : "down"} />
          <Metric label="Record" value={`${stats.wins} won, ${stats.losses} lost`} />
          <Metric label="P&L" value={fmtPct(stats.total_pnl_pct)} tone={!stats.total_pnl_pct ? undefined : stats.total_pnl_pct >= 0 ? "up" : "down"} />
          <Metric label="Open" value={String(stats.open)} />
        </StatRow>
      )}

      {trades.length === 0 ? (
        <p className="px-4 py-8 text-center text-body text-dim">
          {loading ? "Loading…" : "No practice trades yet. One opens each time the AI check approves a signal."}
        </p>
      ) : (
      <div className="overflow-auto max-h-[320px]">
        <table className="w-full text-note">
          <thead className="sticky top-0 bg-panel2 text-caption text-dim">
            <tr>
              <th className="px-2 py-2 text-left">When</th>
              <th className="px-2 py-2 text-left">Asset</th>
              <th className="px-2 py-2 text-left">Dir</th>
              <th className="px-2 py-2 text-right">Entry</th>
              <th className="px-2 py-2 text-right hidden sm:table-cell">SL / TP</th>
              <th className="px-2 py-2 text-left">Status</th>
              <th className="px-2 py-2 text-right">R</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id} className="border-t border-edge">
                <td className="px-2 py-2 text-faint whitespace-nowrap">{timeAgo(t.opened_at)}</td>
                <td className="px-2 py-2 font-bold text-cyan">{t.asset}</td>
                <td className={`px-2 py-2 font-bold ${t.direction === "long" ? "text-up" : "text-down"}`}>
                  {t.direction === "long" ? "Long" : "Short"}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{fmtPrice(t.entry)}</td>
                <td className="px-2 py-2 text-right tabular-nums text-faint hidden sm:table-cell">
                  {fmtPrice(t.sl)} / {fmtPrice(t.tp1)}
                </td>
                <td className="px-2 py-2">
                  {t.status === "open" ? (
                    <span className="text-amber">Open</span>
                  ) : (
                    <span className={t.outcome === "win" ? "text-up" : "text-down"}>
                      {sentence(t.outcome ?? "closed")} @ {fmtPrice(t.exit_price)}
                    </span>
                  )}
                </td>
                <td className={`px-2 py-2 text-right tabular-nums font-bold ${
                  t.r_multiple == null ? "text-faint" : t.r_multiple >= 0 ? "text-up" : "text-down"
                }`}>
                  {t.r_multiple == null ? "—" : `${t.r_multiple > 0 ? "+" : ""}${t.r_multiple}R`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
      <p className="px-4 py-3 text-note text-faint border-t border-edge">
        It opens a practice trade at the signal price and closes it at the target or the stop. Watch how it does here before using real money.
      </p>
    </section>
  );
}
