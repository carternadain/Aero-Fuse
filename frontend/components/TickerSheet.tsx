"use client";

import { useEffect, useState } from "react";
import { Bell, History } from "lucide-react";
import { ago, api, fmtMove, fmtPrice, fmtPct } from "@/lib/api";
import { haptic, on, openAlerts, type Kind, type TickerTarget } from "@/lib/bus";
import { useLive } from "@/lib/live";
import type { NewsItem } from "@/lib/types";
import PriceChart, { ASSET_RANGES, ChartModeToggle, POLL_MS, PositionNote, RANGE_LABEL, RangeTabs, fmtTime, useChartMode, type ChartData, type Range } from "./PriceChart";
import StarButton from "./StarButton";
import Position from "./Position";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import { Disclosure, Empty, SHEET_BTN, Sheet } from "./ui";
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

/** The 1-year score in words. Same steps as the list it came from, said as a comparison with its own past year. */
const compared = (score: number) => score >= 75 ? "Much cheaper than usual" : score >= 60 ? "Cheaper than usual"
  : score >= 40 ? "About its usual price" : score >= 25 ? "Pricier than usual" : "Much pricier than usual";

const pct = (v: number | null) => (v == null ? "—" : fmtPct(v));
const toneOf = (v: number | null) => (v == null || Math.abs(v) < 0.05 ? undefined : v > 0 ? "up" as const : "down" as const);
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
  const [extra, setExtra] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setTry] = useState(0);
  const [news, setNews] = useState<NewsItem[]>([]);
  const { holdings } = useLive();

  useEffect(() => {
    api.get<Why>(`/api/ticker/${encodeURIComponent(sym)}/why${target.kind ? `?kind=${target.kind}` : ""}`)
      .then((w) => { setWhy(w); setKind(w.kind); }).catch(() => { setFailed(true); setKind((k) => k ?? "stock"); });
  }, [sym, target.kind, attempt]);

  useEffect(() => {
    if (!kind) return;
    let alive = true;
    api.get<{ items: NewsItem[] }>(`/api/ticker/${encodeURIComponent(sym)}/news?kind=${kind}`)
      .then((r) => { if (alive) setNews(r.items.slice(0, 3)); }).catch(() => { /* the page is fine without headlines */ });
    return () => { alive = false; };
  }, [sym, kind]);

  useEffect(() => {
    if (!kind) return;
    let alive = true;
    const load = () => api.get<ChartData>(`/api/chart/${kind}/${encodeURIComponent(sym)}?range=${range}${mode === "candles" ? "&candles=1" : ""}`)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setData((d) => d ?? { points: [], baseline: null, change: null, change_pct: null }); });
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
  const low = why?.low_52w ?? null, high = why?.high_52w ?? null;
  const spot = last != null && low != null && high != null && high > low ? Math.min(100, Math.max(0, ((last - low) / (high - low)) * 100)) : null;
  const more: [string, string][] = why ? [
    ["Average of the last 50 days", usd(why.sma50)],
    ["Average of the last 200 days", usd(why.sma200)],
    ["RSI, 14 days (over 70 is hot, under 30 is cold)", why.rsi?.toFixed(0) ?? "—"],
    ...(why.next_earnings ? [["Next earnings", new Date(why.next_earnings + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })] as [string, string]] : []),
    ...(why.target_mean != null ? [["Analysts' average target", usd(why.target_mean)] as [string, string]] : []),
  ] : [];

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

        {mine.length > 0 && <Position lots={mine} all={holdings} />}

        <section className="px-4 mt-6" aria-label="Where the price stands">
          <h3 className="text-head font-bold text-txt">Where the price stands</h3>
          {failed ? <Empty retry={() => { setFailed(false); setTry((n) => n + 1); }}>Couldn&apos;t load the details for {sym}.</Empty> : !why ? (
            <div className="mt-2 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : (
            <>
              {why.score != null && (
                <div className="mt-1">
                  <p className="font-display text-[26px] leading-tight" style={{ color: scoreColor(why.score) }}>{compared(why.score)}</p>
                  <p className="mt-0.5 text-note text-dim tabular-nums">
                    Compared with its own past year it scores {why.score.toFixed(0)} of 100, where 100 is cheapest{why.label ? ` (“${why.label}”)` : ""}.
                  </p>
                </div>
              )}
              {spot != null && (
                <div className="mt-4" role="img" aria-label={`Between ${usd(low)} and ${usd(high)} over the past year. Now ${usd(last)}.`}>
                  <div className="relative h-5" aria-hidden>
                    <div className="absolute inset-x-0 bottom-1 border-t-2 border-edge2" />
                    <span className="absolute bottom-0 h-2.5 w-0.5 bg-txt -translate-x-1/2" style={{ left: `${spot}%` }} />
                    <span className="absolute -top-1 text-caption font-semibold leading-none text-txt whitespace-nowrap"
                          style={{ left: `${spot}%`, transform: `translateX(-${spot < 12 ? 0 : spot > 88 ? 100 : 50}%)` }}>Now</span>
                  </div>
                  <div className="mt-1 flex justify-between text-note text-dim tabular-nums" aria-hidden>
                    <span>{usd(low)} low</span><span>past year</span><span>{usd(high)} high</span>
                  </div>
                </div>
              )}
              <ul className="mt-3 space-y-2">
                {why.reasons.map((r, i) => (
                  <li key={i} className="flex gap-2.5 text-body leading-snug text-txt">
                    <span aria-hidden className={`mt-[7px] w-1.5 h-1.5 rounded-full shrink-0 ${r.tone === "up" ? "bg-up" : r.tone === "down" ? "bg-down" : "bg-faint"}`} />
                    {r.text}
                  </li>
                ))}
                {!why.reasons.length && <li className="text-body text-dim">There isn&apos;t enough price history to say more yet.</li>}
              </ul>
              <div className="mt-4 rounded-xl border border-edge overflow-hidden">
                <StatRow className="!grid-cols-3 border-b-0 max-sm:[&>:first-child:nth-last-child(odd)]:!col-span-1">
                  <StatTile label="1 week" value={pct(why.chg_1w)} tone={toneOf(why.chg_1w)} />
                  <StatTile label="1 month" value={pct(why.chg_1m)} tone={toneOf(why.chg_1m)} />
                  <StatTile label="3 months" value={pct(why.chg_3m)} tone={toneOf(why.chg_3m)} />
                </StatRow>
              </div>
            </>
          )}
        </section>

        {news.length > 0 && (
          <section className="mt-6" aria-label={`${sym} in the news`}>
            <h3 className="px-4 text-head font-bold text-txt">In the news</h3>
            <ul className="mt-1 divide-y divide-edge">
              {news.map((n) => (
                <li key={n.id}>
                  <a href={n.url} target="_blank" rel="noreferrer"
                     className="block px-4 py-3 hover:bg-panel2/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                    <span className="block text-body font-semibold leading-snug text-txt">{n.title}</span>
                    <span className="block mt-0.5 text-note text-dim">{n.source} · {ago(n.published)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        {why && (
          <div className="px-4 mt-3 pb-5">
            <button type="button" aria-expanded={extra} onClick={() => { haptic(); setExtra(!extra); }}
                    className="w-full min-h-11 flex items-center justify-between text-body font-semibold text-dim hover:text-txt rounded-lg focus-visible:outline-2 focus-visible:outline-cyan">
              Technical numbers <Disclosure open={extra} />
            </button>
            {extra && (
              <>
                <dl className="divide-y divide-edge text-body">
                  {more.map(([k, v]) => (
                    <div key={k} className="py-2.5 flex justify-between gap-3">
                      <dt className="text-dim">{k}</dt><dd className="font-semibold text-txt tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
                {why.score != null && <button type="button" className="btn mt-2" onClick={() => setHistory(true)}><History size={14} aria-hidden /> See the score over time</button>}
              </>
            )}
            <p className="mt-2 text-note text-dim">From price history and public analyst data. Not advice.</p>
          </div>
        )}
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
