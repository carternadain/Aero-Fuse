"use client";

import { useMemo, useState } from "react";
import { LayoutGrid } from "lucide-react";
import { fmtPct } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { sectorMoves, useDiscover, type Period } from "@/lib/discover";
import { tileColor } from "./PortfolioHeatmap";
import Skeleton from "./Skeleton";
import { Seg } from "./ui";

const PERIODS: [Period, string][] = [["chg_1d", "1D"], ["chg_1w", "1W"], ["chg_1m", "1M"], ["chg_3m", "3M"]];
// 5% is a big day; a quarter needs a wider scale to show any contrast
const SCALE: Record<Period, number> = { chg_1d: 5, chg_1w: 10, chg_1m: 20, chg_3m: 35 };

/** Every Swing Ideas name, grouped by sector and colored by its move, hottest sector first. */
export default function SectorMap() {
  const { stocks: rows } = useDiscover();
  const [p, setP] = useState<Period>("chg_1d");
  const sectors = useMemo(() => sectorMoves(rows ?? [], p), [rows, p]);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><LayoutGrid size={14} />Sectors</span>
        <Seg compact label="Time range" value={p} onChange={setP} options={PERIODS} />
      </div>
      {!rows ? (
        <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : (
        <div className="p-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {sectors.map((s) => (
            <div key={s.name} className="rounded-xl border border-edge bg-panel2/30 p-2.5">
              <div className="flex items-baseline justify-between mb-2 px-0.5">
                <span className="text-note font-extrabold text-txt">{s.name}</span>
                <span className="text-caption tabular-nums">
                  <span className="text-faint mr-1.5">{s.up}/{s.n} up</span>
                  <b className={(s.avg ?? 0) >= 0 ? "text-up" : "text-down"}>{s.avg != null ? fmtPct(s.avg) : "—"}</b>
                </span>
              </div>
              <div className="grid grid-cols-4 sm:grid-cols-5 gap-1">
                {s.list.map((x) => {
                  const v = x[p];
                  return (
                    <button key={x.symbol} onClick={() => openTicker({ symbol: x.symbol, kind: "stock" })}
                            title={x.name}
                            className="rounded-md px-1 py-1.5 text-center hover:brightness-125 active:brightness-150 transition-[filter]"
                            style={{ background: tileColor(v != null ? (v / SCALE[p]) * 5 : null) }}>
                      <div className="text-caption font-extrabold text-txt leading-tight truncate">{x.symbol}</div>
                      <div className="text-caption tabular-nums text-txt">{v != null ? fmtPct(v) : "—"}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
