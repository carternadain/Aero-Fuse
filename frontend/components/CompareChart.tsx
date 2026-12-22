"use client";

import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows, Star, Plus, X } from "lucide-react";
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { api, fmtPct } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { useStars } from "@/lib/stars";
import Skeleton from "./Skeleton";
import { Empty, Seg } from "./ui";

interface Cmp { range: string; symbols: { symbol: string; kind: "crypto" | "stock"; change_pct: number }[]; points: Record<string, number>[] }

const RANGES = ["1W", "1M", "3M", "1Y"] as const;
const COLORS = ["var(--color-up)", "var(--color-amber)", "var(--color-cyan)", "var(--color-down)"];
const PRESETS: [string, string[]][] = [
  ["Space", ["RDW", "LUNR", "RKLB"]],
  ["Oil majors", ["XOM", "CVX", "OXY"]],
  ["Nuclear", ["CCJ", "OKLO", "SMR"]],
  ["Crypto", ["BTC", "ETH", "SOL"]],
  ["AI chips", ["NVDA", "AMD", "AVGO"]],
];
const KEY = "compare-v1";

/** Up to 4 tickers on one chart as % change, so a move in one is easy to compare with peers. */
export default function CompareChart() {
  const { items: stars } = useStars();
  const [syms, setSyms] = useState<string[]>(["RDW", "LUNR", "RKLB"]);
  const [range, setRange] = useState<(typeof RANGES)[number]>("1M");
  const [data, setData] = useState<Cmp | null>(null);
  const [add, setAdd] = useState("");
  const [hover, setHover] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (Array.isArray(s) && s.length) setSyms(s); } catch { /* */ }
  }, []);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(syms)); } catch { /* */ }
    if (!syms.length) { setData(null); return; }
    let alive = true;
    setData(null);
    api.get<Cmp>(`/api/compare?symbols=${syms.join(",")}&range=${range}`).then((d) => alive && setData(d)).catch(() => {});
    return () => { alive = false; };
  }, [syms, range]);

  const push = (s: string) => {
    const v = s.trim().toUpperCase();
    if (v && !syms.includes(v) && syms.length < 4) setSyms([...syms, v]);
    setAdd("");
  };

  const shown = hover ?? data?.points[data.points.length - 1] ?? null;
  const order = data?.symbols.map((s) => s.symbol) ?? [];
  const winner = useMemo(() => [...(data?.symbols ?? [])].sort((a, b) => b.change_pct - a.change_pct)[0], [data]);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><GitCompareArrows size={14} />Compare</span>
        <Seg compact label="Time range" value={range} onChange={setRange} options={RANGES.map((r) => [r, r] as const)} />
      </div>
      <div className="px-4 pt-4 grid grid-cols-2 sm:flex sm:flex-wrap gap-2 items-center">
        {syms.map((s) => {
          const i = order.indexOf(s);
          return (
            <span key={s} className="flex items-center gap-1.5 pl-3 pr-1 min-h-10 rounded-xl border border-edge2 text-note font-bold text-txt">
              <span className="w-2 h-2 shrink-0 rounded-full" style={{ background: COLORS[i >= 0 ? i : syms.indexOf(s)] }} />
              <button className="min-h-10 min-w-10 text-left" onClick={() => openTicker({ symbol: s })}>{s}</button>
              <span className="flex-1 text-right tabular-nums text-dim font-semibold">
                {shown?.[s] != null ? fmtPct(shown[s]) : ""}
              </span>
              <button className="size-10 max-sm:-ml-1 inline-flex items-center justify-center text-faint hover:text-txt" aria-label={`Remove ${s}`} onClick={() => setSyms(syms.filter((x) => x !== s))}><X size={13} /></button>
            </span>
          );
        })}
        {syms.length < 4 && (
          <form onSubmit={(e) => { e.preventDefault(); push(add); }} className="flex items-center gap-2 max-sm:col-span-2">
            <input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Add ticker" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="go"
                   aria-label="Ticker to add" className="field sm:!w-32 uppercase placeholder:normal-case" />
            <button className="btn btn-icon" type="submit" aria-label="Add ticker"><Plus size={16} /></button>
          </form>
        )}
      </div>
      <div className="px-4 pt-3 flex gap-1.5 overflow-x-auto [scrollbar-width:none]" data-noswipe>
        {PRESETS.map(([name, list]) => (
          <button key={name} onClick={() => setSyms(list)} className="chip">
            {name}
          </button>
        ))}
        {stars.length >= 2 && (
          <button onClick={() => setSyms(stars.slice(0, 4).map((s) => s.symbol))}
                  className="chip"><Star size={13} className="text-amber" aria-hidden />My stars</button>
        )}
      </div>
      <div className="h-[230px] mt-2" data-noswipe onMouseLeave={() => setHover(null)} onTouchEnd={() => setHover(null)}>
        {!data ? (
          syms.length ? <Skeleton className="mx-3 h-full" /> : <Empty>Add a ticker to compare.</Empty>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.points} margin={{ top: 8, bottom: 8, left: 8, right: 8 }}
                       onMouseMove={(e) => { const i = Number((e as { activeTooltipIndex?: number | string }).activeTooltipIndex);
                                             if (!Number.isNaN(i) && data.points[i]) setHover(data.points[i]); }}>
              <YAxis hide domain={["dataMin", "dataMax"]} />
              <ReferenceLine y={0} stroke="var(--color-edge2)" strokeDasharray="3 4" />
              <Tooltip content={() => null} cursor={{ stroke: "var(--color-faint)", strokeDasharray: "3 3" }} />
              {order.map((s, i) => (
                <Line key={s} type="linear" dataKey={s} stroke={COLORS[i]} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="px-4 pb-4 text-note text-dim">
        {hover?.t ? new Date(hover.t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: range === "1W" ? "numeric" : undefined })
          : winner ? <>Leader over {range}: <b className="text-txt">{winner.symbol}</b> {fmtPct(winner.change_pct)}</> : " "}
      </div>
    </section>
  );
}
