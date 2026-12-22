"use client";

import type { EdgeReport, Stats } from "@/lib/types";
import { fmtPnl } from "@/lib/api";
import Stat, { StatRow } from "./StatTile";

export default function StatsBar({ stats, edge }: { stats: Stats | null; edge?: EdgeReport | null }) {
  if (!stats) return null;
  const wr = stats.win_rate;
  const aiTake = edge?.ai_take;
  const aiSkip = edge?.ai_skip;
  return (
    <div className="panel overflow-hidden">
     <StatRow className="sm:[grid-template-columns:repeat(auto-fit,minmax(130px,1fr))] !border-b-0">
      <Stat
        label="Win rate"
        value={stats.closed ? `${wr}%` : "—"}
        tone={wr >= 70 ? "up" : wr >= 50 ? "amber" : stats.closed ? "down" : undefined}
      />
      {aiTake && aiTake.total > 0 && (
        <Stat
          label="AI said take"
          value={`${aiTake.win_rate}% (${aiTake.total})`}
          tone={(aiTake.win_rate ?? 0) >= 60 ? "up" : "amber"}
        />
      )}
      {aiSkip && aiSkip.total > 0 && (
        <Stat
          label="AI said skip"
          value={`${aiSkip.win_rate}% (${aiSkip.total})`}
          tone="down"
        />
      )}
      <Stat label="Record" value={`${stats.wins} won, ${stats.losses} lost`} />
      <Stat
        label="Total"
        value={fmtPnl(stats.total_pnl_pct)}
        tone={stats.total_pnl_pct > 0 ? "up" : stats.total_pnl_pct < 0 ? "down" : undefined}
      />
      <Stat label="Average reward" value={stats.avg_rr ? `${stats.avg_rr}R` : "—"} />
      <Stat label="Open" value={String(stats.open_trades)} />
      <Stat
        label="Best"
        value={stats.best_trade ? `${stats.best_trade.asset} ${fmtPnl(stats.best_trade.pnl_pct)}` : "—"}
        tone="up"
      />
      <Stat
        label="Worst"
        value={stats.worst_trade ? `${stats.worst_trade.asset} ${fmtPnl(stats.worst_trade.pnl_pct)}` : "—"}
        tone="down"
      />
     </StatRow>
    </div>
  );
}
