"use client";

import { useEffect, useState } from "react";
import { Bell, CalendarClock, History } from "lucide-react";
import { api, fmtMove, fmtPrice, fmtPct } from "@/lib/api";
import { on, openAlerts, type Kind, type TickerTarget } from "@/lib/bus";
import { useLive } from "@/lib/live";
import { fmtCents, fmtQty } from "@/lib/privacy";
import PriceChart, { ASSET_RANGES, ChartModeToggle, POLL_MS, PositionNote, RANGE_LABEL, RangeTabs, fmtTime, useChartMode, type ChartData, type Range } from "./PriceChart";
import StarButton from "./StarButton";
import Skeleton from "./Skeleton";
import { SHEET_BTN, Sheet } from "./ui";
import { later } from "@/lib/later";

const ScoreHistoryChart = later(() => import("./ScoreHistoryChart"));

export interface Why {
  symbol: string; kind: Kind; name: string | null; sector: string | null;
  price: number | null; change_1d: number | null;
  score: number | null; label: string | null; rsi: number | null; trend: string | null;
  sma50: number | null; sma200: number | null; high_52w: number | null; low_52w: number | null;
  chg_1w: number | null; chg_1m: number | null; chg_3m: number | null;
  daily_vol_pct: number | null; next_earnings: string | null; days_to_earnings: number | null;
  target_mean: number | null;
  reasons: { tone: "up" | "down" | "flat"; text: string }[];
}

export function scoreColor(score: number): string {
  if (score >= 75) return "var(--color-up)";
  if (score >= 60) return "var(--color-cyan)";
  if (score >= 40) return "var(--color-amber)";
  if (score >= 25) return "var(--color-warn)";
  return "var(--color-down)";
}

const pct = (v: number | null) => (v == null ? "—" : fmtPct(v));
const usd = (v: number | null) => (v == null ? "—" : `$${fmtPrice(v)}`);

function TickerSheet({ target, onClose }: { target: TickerTarget; onClose: () => void }) {
  const sym = target.symbol.toUpperCase();
  const [kind, setKind] = useState<Kind | undefined>(target.kind);
  const [why, setWhy] = useState<Why | null>(null);
  const [range, setRange] = useState<Range>("1D");
  const [data, setData] = useState<ChartData | null>(null);
  const [scrub, setScrub] = useState<{ t: number; p: number } | null>(null);
  const [mode, setMode] = useChartMode();
  const [history, setHistory] = useState(false);
  const { holdings } = useLive();

  useEffect(() => {
    api.get<Why>(`/api/ticker/${encodeURIComponent(sym)}/why${target.kind ? `?kind=${target.kind}` : ""}`)
      .then((w) => { setWhy(w); setKind(w.kind); }).catch(() => setKind((k) => k ?? "stock"));
  }, [sym, target.kind]);

  useEffect(() => {
    if (!kind) return;
    let alive = true;
    const load = () => api.get<ChartData>(`/api/chart/${kind}/${encodeURIComponent(sym)}?range=${range}${mode === "candles" ? "&candles=1" : ""}`)
      .then((d) => { if (alive) setData(d); }).catch(() => {});
    setData((d) => (d && mode === "candles" && !d.candles ? d : null)); // keep the line up while candles load
    load();
    const ms = POLL_MS[range];
    const t = ms ? setInterval(load, ms) : undefined;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [kind, sym, range, mode]);

  const pts = data?.points ?? [];
  const last = pts.length ? pts[pts.length - 1].p : why?.price ?? null;
  const shown = scrub?.p ?? last;
  const base = data?.baseline ?? null;
  const chg = shown != null && base != null ? shown - base : null;
  const chgPct = chg != null && base ? (chg / base) * 100 : null;

  const mine = holdings.filter((h) => h.symbol === sym && h.kind === kind);
  const mineQty = mine.reduce((t, h) => t + h.qty, 0);
  const mineVal = mine.reduce((t, h) => t + (h.value ?? 0), 0);
  const minePriced = mine.some((h) => h.value != null); // no price right now: show a dash, not $0.00

  const Stat = ({ k, v, tone }: { k: string; v: React.ReactNode; tone?: string }) => (
    <div className="rounded-lg bg-panel2/50 px-3 py-2">
      <div className="text-note text-dim">{k}</div>
      <div className={`text-body font-bold tabular-nums ${tone ?? "text-txt"}`}>{v}</div>
    </div>
  );

  return (
    <Sheet tall title={sym} onClose={onClose}
           sub={[why?.name, why?.sector ?? (kind === "crypto" ? "Crypto" : "Stock / ETF")].filter(Boolean).join(" · ")}
           actions={<>
             <StarButton symbol={sym} kind={kind} size={17} className={SHEET_BTN} />
             <button className={SHEET_BTN} title="Price alert" aria-label="Price alert" onClick={() => openAlerts({ symbol: sym, kind, price: last ?? undefined })}>
               <Bell size={17} />
             </button>
           </>}>
        <div className="px-4">
          <div className="font-display text-[44px] leading-tight text-txt [font-variant-numeric:tabular-nums]">
            {shown != null ? `$${fmtPrice(shown)}` : <Skeleton className="h-10 w-44" />}
          </div>
          <div className="text-note h-4 tabular-nums">
            {chg != null && (
              <span className={chg >= 0 ? "text-up" : "text-down"}>
                {chg >= 0 ? "▲" : "▼"} ${fmtMove(chg, shown)} ({Math.abs(chgPct ?? 0).toFixed(2)}%)
              </span>
            )}
            <span className="text-dim ml-1.5">{scrub ? fmtTime(scrub.t, range) : RANGE_LABEL[range]}</span>
          </div>
        </div>

        <div className="mt-3" data-noswipe>
          <PriceChart data={data} range={range} height={220} onScrub={setScrub} mode={mode} label={`${sym} price, ${RANGE_LABEL[range].toLowerCase()}`} />
          <div className="pl-2 pr-1 mt-2 border-t border-edge/60 pt-1 flex items-center gap-1">
            <div className="flex-1 min-w-0"><RangeTabs value={range} onChange={setRange} ranges={ASSET_RANGES} /></div>
            <ChartModeToggle mode={mode} onChange={setMode} />
          </div>
          <PositionNote data={data} price={last} />
        </div>

        {mine.length > 0 && (
          <div className="mx-4 mt-4 rounded-xl border border-edge bg-panel2/30 px-4 py-3 flex justify-between text-body">
            <span className="text-dim">You own {fmtQty(mineQty, 4)} {kind === "crypto" ? sym : mineQty === 1 ? "share" : "shares"}</span>
            <span className="font-bold tabular-nums text-txt">{minePriced ? fmtCents(mineVal) : "—"}</span>
          </div>
        )}

        <div className="px-4 mt-5 pb-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-head font-extrabold text-txt">What stands out</div>
            {why?.score != null && (
              <button className="btn" onClick={() => setHistory(true)}>
                <History size={12} /> Score history
              </button>
            )}
          </div>
          {!why ? (
            <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-9" />)}</div>
          ) : (
            <>
              {why.score != null && (
                <>
                <div className="flex items-center gap-3 mb-2">
                  <div className="font-display text-[34px] leading-none" style={{ color: scoreColor(why.score) }}>{why.score.toFixed(0)}</div>
                  <div className="flex-1">
                    <div className="text-note font-bold" style={{ color: scoreColor(why.score) }}>{why.label}</div>
                    <div className="h-1.5 rounded-full bg-edge mt-1 overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${why.score}%`, background: scoreColor(why.score) }} />
                    </div>
                  </div>
                </div>
                <p className="mb-3 text-note text-dim">Buy score out of 100. Higher means cheaper than usual for the past year.</p>
                </>
              )}
              <ul className="space-y-1.5">
                {why.reasons.map((r, i) => (
                  <li key={i} className="flex gap-2.5 text-body leading-snug text-dim">
                    <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${r.tone === "up" ? "bg-up" : r.tone === "down" ? "bg-down" : "bg-faint"}`} />
                    {r.text}
                  </li>
                ))}
                {!why.reasons.length && <li className="text-note text-faint">Not enough price history to explain this one yet.</li>}
              </ul>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-4">
                <Stat k="1 week" v={pct(why.chg_1w)} tone={(why.chg_1w ?? 0) >= 0 ? "text-up" : "text-down"} />
                <Stat k="1 month" v={pct(why.chg_1m)} tone={(why.chg_1m ?? 0) >= 0 ? "text-up" : "text-down"} />
                <Stat k="3 months" v={pct(why.chg_3m)} tone={(why.chg_3m ?? 0) >= 0 ? "text-up" : "text-down"} />
                <Stat k="52-week high" v={usd(why.high_52w)} />
                <Stat k="52-week low" v={usd(why.low_52w)} />
                <Stat k="RSI (14)" v={why.rsi?.toFixed(0) ?? "—"} />
                <Stat k="50-day avg" v={usd(why.sma50)} />
                <Stat k="200-day avg" v={usd(why.sma200)} />
                <Stat k="Typical day" v={why.daily_vol_pct != null ? `±${why.daily_vol_pct.toFixed(1)}%` : "—"} />
                {why.target_mean != null && <Stat k="Analyst target" v={usd(why.target_mean)} />}
                {why.next_earnings && (
                  <Stat k="Next earnings" tone={(why.days_to_earnings ?? 99) <= 14 ? "text-amber" : undefined}
                        v={<span className="flex items-center gap-1"><CalendarClock size={12} />
                          {new Date(why.next_earnings + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" })}</span>} />
                )}
              </div>
              <p className="text-note text-dim mt-3">Facts from price history and public analyst data, not a recommendation.</p>
            </>
          )}
        </div>
      {history && (
        <ScoreHistoryChart kind={kind === "crypto" ? "crypto" : "stock"} id={kind === "crypto" ? target.cgId ?? sym.toLowerCase() : sym}
                           symbol={sym} onClose={() => setHistory(false)} />
      )}
    </Sheet>
  );
}

/** Mount once: opens the ticker sheet whenever anything calls openTicker(). */
export default function TickerHost() {
  const [t, setT] = useState<TickerTarget | null>(null);
  useEffect(() => on<TickerTarget>("app:ticker", setT), []);
  return t ? <TickerSheet key={`${t.symbol}:${t.kind}`} target={t} onClose={() => setT(null)} /> : null;
}
