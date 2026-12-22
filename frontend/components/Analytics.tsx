"use client";

import { useEffect, useState } from "react";
import { BarChart3 } from "lucide-react";
import type { Analytics as AnalyticsT, AnalyticsBucket } from "@/lib/types";
import Metric, { StatRow } from "./StatTile";
import { api, fmtR, sentence } from "@/lib/api";
import { Empty, RefreshButton } from "./ui";
import { SkeletonRows } from "./Skeleton";

function BucketTable({ title, rows }: { title: string; rows: AnalyticsBucket[] }) {
  return (
    <div className="space-y-1">
      <p className="text-body text-txt font-semibold">{title}</p>
      {rows.length === 0 && <p className="text-note text-dim">—</p>}
      {rows.map((r) => (
        <div key={r.key} className="py-1">
          <div className="flex items-baseline justify-between gap-2 text-body tabular-nums">
            <span className="truncate text-txt">{sentence(r.key)}</span>
            <span className={`font-semibold ${r.expectancy_r >= 0 ? "text-up" : "text-down"}`}>
              {fmtR(r.expectancy_r)}
            </span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-edge overflow-hidden" aria-hidden>
            <div className="h-full rounded-full"
                 style={{ width: `${Math.min(100, Math.abs(r.expectancy_r) * 30)}%`,
                          background: r.expectancy_r >= 0 ? "var(--color-up)" : "var(--color-down)" }} />
          </div>
          <div className="mt-1 text-note text-dim tabular-nums">Won {r.win_rate}% of {r.trades} trade{r.trades === 1 ? "" : "s"}</div>
        </div>
      ))}
    </div>
  );
}

export default function Analytics() {
  const [a, setA] = useState<AnalyticsT | null>(null);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    api.get<AnalyticsT>("/api/analytics").then(setA).catch(() => {}).finally(() => setLoading(false));
  };
  useEffect(load, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <BarChart3 size={14} /> Performance
          <span className="panel-sub text-note text-dim font-normal ml-1">In R, the amount you risk per trade{a ? ` · ${a.sample} trades` : ""}</span>
        </span>
        <RefreshButton what="performance" busy={loading} onClick={load} />
      </div>

      {!a || a.sample === 0 ? (
        loading ? <SkeletonRows /> : <Empty>Close a trade and your stats show up here.</Empty>
      ) : (
        <>
          <StatRow className="sm:grid-cols-3 lg:grid-cols-6">
            <Metric label="Expectancy" value={fmtR(a.expectancy_r)} tone={a.expectancy_r >= 0 ? "up" : "down"} />
            <Metric label="Profit factor" value={a.profit_factor != null ? `${a.profit_factor}` : "—"} tone={(a.profit_factor ?? 0) >= 1 ? "up" : "down"} />
            <Metric label="Average win" value={fmtR(a.avg_win_r)} tone="up" />
            <Metric label="Average loss" value={fmtR(a.avg_loss_r)} tone="down" />
            <Metric label="Total" value={fmtR(a.total_r)} tone={a.total_r >= 0 ? "up" : "down"} />
            <Metric label="Best / worst" value={`${fmtR(a.best_r)} / ${fmtR(a.worst_r)}`} />
          </StatRow>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-5 p-4">
            <BucketTable title="By signal source" rows={a.by_source} />
            <BucketTable title="By asset" rows={a.by_asset} />
            <BucketTable title="By entry hour (UTC)" rows={a.by_hour} />
          </div>
          <p className="px-4 pb-4 text-note text-dim">
            Expectancy is what an average trade earns, in units of what you risked. Above zero with a profit factor over 1 means your setups make money.
          </p>
        </>
      )}
    </section>
  );
}
