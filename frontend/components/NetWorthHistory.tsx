"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api } from "@/lib/api";
import { fmtCents, setHidden, usePrivacy } from "@/lib/privacy";
import { useLive } from "@/lib/live";
import { recall, remember } from "@/lib/remember";
import { fmtUsd } from "./NetWorth";
import AnimatedNumber from "./AnimatedNumber";
import Skeleton from "./Skeleton";
import PriceChart, { POLL_MS, RANGE_LABEL, fmtTime, type ChartData, type Range } from "./PriceChart";
import Glide from "./Glide";

interface Row {
  date: string;
  assets: number;
  liabilities: number;
  net_worth: number;
  investments: number | null;
  cash: number | null;
  property: number | null;
  source: "live" | "backup" | "rebuilt" | "estimate" | null;
}

interface NwChart extends ChartData { backfilled?: boolean; history_since?: string | null }

type HRange = "LIVE" | "1D" | "1W" | "1M" | "3M" | "1Y" | "5Y" | "ALL";
const LIVE_KEYS: HRange[] = ["LIVE", "1D", "1W"];
const isLiveRange = (r: HRange) => LIVE_KEYS.includes(r);
// `days`: window length. A history range is offered only when the data reaches past the
// previous one, so every chip shows something new.
const RANGES: { key: HRange; label: string; days: number | null }[] = [
  { key: "LIVE", label: "Live", days: null },
  { key: "1D", label: "1D", days: null },
  { key: "1W", label: "1W", days: null },
  { key: "1M", label: "1M", days: 30 },
  { key: "3M", label: "3M", days: 91 },
  { key: "1Y", label: "1Y", days: 365 },
  { key: "5Y", label: "5Y", days: 1826 },
  { key: "ALL", label: "Max", days: null },
];
const HIST = RANGES.filter((r) => !isLiveRange(r.key));
const KEY = "nwh-range";
const BENCH_KEY = "nwh-bench";
const DAY = 86_400_000;
const MAX_POINTS = 420; // long ranges are thinned to about weekly so the line stays light

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const unix = (d: string) => ms(d) / 1000;
const hasSplit = (r: Row) => r.investments != null && r.cash != null && r.property != null;
const isEst = (r: Row | null | undefined) => r?.source === "estimate";
const fmtSignedPct = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}%`;
const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Keep about one row per `step` days (always the last), so long ranges space evenly in time. */
function thin(rows: Row[], stepDays: number): Row[] {
  if (stepDays <= 1) return rows;
  const out: Row[] = [];
  let next = -Infinity;
  rows.forEach((r, i) => {
    const t = ms(r.date);
    if (t >= next || i === rows.length - 1) { out.push(r); next = t + stepDays * DAY - DAY / 2; }
  });
  return out;
}

export default function NetWorthHistory() {
  const hidden = usePrivacy();
  const [saved, setSaved] = useState<Row[] | null>(null);
  // What you're worth right now. Every range ends on this one figure, so switching ranges never changes it.
  const { totals, loaded, cached, updatedAt } = useLive();
  const [range, setRange] = useState<HRange>("1D");
  const [scrub, setScrub] = useState<{ t: number; p: number } | null>(null);
  // Lines already fetched, by range, so going back to one draws at once while it refreshes.
  const [lives, setLives] = useState<Partial<Record<HRange, NwChart>>>({});
  const keepLive = (r: HRange, d: NwChart) => {
    setLives((cur) => ({ ...cur, [r]: d }));
    remember(`nw:${r}`, d);
  };
  // Whether the intraday line actually moves (live-priced holdings), and whether estimated earlier days
  // are in. Until each is known its ranges are offered, so the picker doesn't grow while Home loads.
  const [hasLive, setHasLive] = useState(true);
  const [histReady, setHistReady] = useState(false);
  const [bench, setBench] = useState(false);                          // compare to the S&P 500
  const [spy, setSpy] = useState<{ t: number; p: number }[] | null>(null);
  useEffect(() => { try { setBench(localStorage.getItem(BENCH_KEY) === "1"); } catch { /* private mode */ } }, []);
  useEffect(() => {
    if (!bench || spy) return;
    let alive = true;
    api.get<{ points: { t: number; p: number }[] }>("/api/benchmark?days=1830")
      .then((d) => { if (alive) setSpy(d.points ?? []); })
      .catch(() => { if (alive) setSpy([]); });
    return () => { alive = false; };
  }, [bench, spy]);
  const toggleBench = () => {
    const on = !bench;
    setBench(on);
    try { localStorage.setItem(BENCH_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  };

  useEffect(() => {
    try {
      const r = localStorage.getItem(KEY) as HRange | null;
      if (r && RANGES.some((x) => x.key === r)) setRange(r);
    } catch { /* private mode */ }
  }, []);

  useEffect(() => {
    let alive = true;
    // What this device last showed first, then recorded days, then the same list with estimated earlier days prepended.
    const old = recall<Row[]>("nw:history");
    if (old) setSaved(old);
    const lines: Partial<Record<HRange, NwChart>> = {};
    for (const k of LIVE_KEYS) { const d = recall<NwChart>(`nw:${k}`); if (d) lines[k] = d; }
    setLives((cur) => ({ ...lines, ...cur }));
    api.get<Row[]>("/api/networth/history")
      .then((d) => { if (alive) setSaved((cur) => cur ?? (Array.isArray(d) ? d : [])); })
      .catch(() => { if (alive) setSaved((cur) => cur ?? []); });
    api.get<Row[]>("/api/networth/history?estimate=true")
      .then((d) => {
        if (!alive || !Array.isArray(d) || !d.length) return;
        setSaved((cur) => (!cur || d.length >= cur.length ? d : cur));
        remember("nw:history", d);
      })
      .catch(() => { /* recorded days are enough */ })
      .finally(() => { if (alive) setHistReady(true); });
    // Probe intraday data: only offer Live/1D/1W (and default to 1D) when the line actually moves.
    api.get<NwChart>("/api/networth/chart?range=1D")
      .then((d) => {
        if (!alive) return;
        const ps = (d?.points ?? []).map((x) => x.p);
        const varies = ps.length > 2 && Math.max(...ps) - Math.min(...ps) > 0.005;
        setHasLive(varies);
        if (varies) keepLive("1D", d);
        // A remembered Live/1D/1W pick with no live data would show an empty hero: fall back to history.
        if (!varies) setRange((r) => (isLiveRange(r) ? "3M" : r));
      })
      .catch(() => {
        if (!alive || recall("nw:1D")) return; // keep the last line rather than drop its ranges
        setHasLive(false);
        setRange((r) => (isLiveRange(r) ? "3M" : r));
      });
    return () => { alive = false; };
  }, []);

  // Saved days, with today's row (saved hourly, so it can lag a holdings edit) replaced by the current totals.
  const today = new Date(updatedAt || Date.now()).toISOString().slice(0, 10); // saved days are UTC dates
  const rows = useMemo<Row[] | null>(() => {
    if (!saved || !totals) return saved;
    return [...saved.filter((r) => r.date < today), { date: today, ...totals, source: "live" }];
  }, [saved, totals, today]);

  // History ranges the data actually reaches; a remembered pick beyond them shows the longest one.
  const spanDays = rows && rows.length > 1 ? (ms(rows[rows.length - 1].date) - ms(rows[0].date)) / DAY : 0;
  const histRanges = useMemo(() => {
    const out = [HIST[0]];
    for (let i = 1; i < HIST.length; i++) {
      const prev = HIST[i - 1].days ?? Infinity;
      if (!histReady || spanDays > prev + 1) out.push(HIST[i]);
    }
    return out;
  }, [spanDays, histReady]);
  const visibleRanges = [...RANGES.filter((r) => hasLive && isLiveRange(r.key)), ...histRanges];
  const eff: HRange = visibleRanges.some((r) => r.key === range) ? range : histRanges[histRanges.length - 1].key;
  const liveMode = isLiveRange(eff);

  // The intraday line, ending on the same current figure.
  const live = lives[eff] ?? null;
  const liveChart = useMemo<NwChart | null>(() => {
    if (!live?.points.length || !totals) return live;
    const p = totals.net_worth;
    const base = live.baseline;
    const change = base != null ? p - base : live.change;
    return { ...live, points: [...live.points.slice(0, -1), { ...live.points[live.points.length - 1], p }],
             change, change_pct: base && change != null ? (change / Math.abs(base)) * 100 : null };
  }, [live, totals]);

  useEffect(() => {
    if (!liveMode) return;
    let alive = true;
    const load = () =>
      api.get<NwChart>(`/api/networth/chart?range=${eff}`)
        .then((d) => { if (alive) keepLive(eff, d); })
        .catch(() => {});
    load();
    const t = POLL_MS[eff as Range] ? setInterval(load, POLL_MS[eff as Range]) : undefined;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [eff, liveMode]);

  const pick = (r: HRange) => {
    setRange(r);
    setScrub(null);
    try { localStorage.setItem(KEY, r); } catch { /* private mode */ }
  };

  // The breakdown/history window; live ranges borrow the 1M window for the breakdown.
  const histKey: HRange = liveMode ? "1M" : eff;
  const inRange = useMemo(() => {
    if (!rows?.length) return [];
    const days = RANGES.find((x) => x.key === histKey)?.days;
    const last = ms(rows[rows.length - 1].date);
    const win = days ? rows.filter((r) => ms(r.date) >= last - days * DAY) : rows;
    const span = win.length > 1 ? (last - ms(win[0].date)) / DAY : 0;
    return thin(win, span > MAX_POINTS ? Math.max(7, Math.ceil(span / MAX_POINTS)) : 1);
  }, [rows, histKey]);

  const chart = useMemo<ChartData | null>(() => {
    if (inRange.length < 2) return null;
    const points = inRange.map((r) => ({ t: unix(r.date), p: r.net_worth }));
    const base = points[0].p;
    const change = points[points.length - 1].p - base;
    return { points, baseline: base, change, change_pct: base ? (change / Math.abs(base)) * 100 : null };
  }, [inRange]);

  // S&P 500 on the same scale: indexed so it starts where your line does on the first day both have.
  // One axis, two lines. It answers "what if that starting balance had simply tracked the index".
  const ghost = useMemo(() => {
    if (!bench || !spy?.length || inRange.length < 2) return null;
    let j = 0, close: number | null = null;
    const closes = inRange.map((r) => {
      const end = unix(r.date) + 86_400; // any close stamped on that calendar day counts
      while (j < spy.length && spy[j].t < end) { close = spy[j].p; j++; }
      return close;
    });
    const k = closes.findIndex((c) => c != null);
    if (k < 0 || k > inRange.length - 2 || inRange[k].net_worth <= 0) return null;
    const scale = inRange[k].net_worth / closes[k]!;
    const line = closes.map((c) => (c == null ? null : c * scale));
    const lastClose = closes[closes.length - 1]!;
    return { line, pct: (lastClose / closes[k]! - 1) * 100,
             yours: (inRange[inRange.length - 1].net_worth / inRange[k].net_worth - 1) * 100, from: inRange[k].date };
  }, [bench, spy, inRange]);

  // Where estimated days end, as a fraction of the chart width (the chart spaces points evenly).
  const estEnd = useMemo(() => {
    const k = inRange.findIndex((r) => !isEst(r));
    if (k <= 0 || inRange.length < 2) return null;
    return k / (inRange.length - 1);
  }, [inRange]);

  const firstSplit = useMemo(() => (rows ?? []).find(hasSplit) ?? null, [rows]);
  const rebuiltTo = useMemo(() => {
    let k = -1;
    inRange.forEach((r, i) => { if (r.source === "rebuilt") k = i; });
    if (k < 0) return null;
    return (inRange[k + 1] ?? inRange[k]).date; // first recorded day after the rebuilt stretch
  }, [inRange]);

  const loading = rows == null || !loaded; // wait for the current figure rather than flash a saved one
  const latest = inRange.length ? inRange[inRange.length - 1] : null;
  const shownRow = (!liveMode && scrub && inRange.find((r) => unix(r.date) === scrub.t)) || latest;
  const first = inRange[0] ?? null;
  const livePts = liveChart?.points ?? [];
  const liveShown = scrub?.p ?? totals?.net_worth ?? (livePts.length ? livePts[livePts.length - 1].p : null);
  const heroVal = liveMode ? liveShown : shownRow?.net_worth ?? null;
  const chg = liveMode
    ? (liveShown != null && live?.baseline != null ? liveShown - live.baseline : null)
    : shownRow && first ? shownRow.net_worth - first.net_worth : null;
  const chgBase = liveMode ? live?.baseline ?? null : first?.net_worth ?? null;
  const pct = chg != null && chgBase ? (chg / Math.abs(chgBase)) * 100 : null;
  const scrubEst = !liveMode && scrub != null && isEst(shownRow);
  // first recorded day, when the visible history starts with estimated days
  const estFrom = !liveMode && chart && estEnd != null ? rows?.find((r) => !isEst(r))?.date ?? null : null;

  // Bucket change covers the picked range, so it adds up to the change under the big number. Within Live, 1D and 1W
  // only prices move (the line holds typed-in balances still); longer ranges start at their first day with a full split.
  const split = shownRow && hasSplit(shownRow) ? shownRow : null;
  const splitBase = liveMode ? split && totals && live?.baseline != null ? { ...split, investments: split.investments! - (totals.net_worth - live.baseline) } : null
    : inRange.find(hasSplit) ?? null;

  const buckets = split ? [
    { key: "inv", label: "Investments", color: "var(--color-cyan)", val: split.investments!, base: splitBase?.investments ?? null },
    { key: "cash", label: "Cash", color: "var(--color-amber)", val: split.cash!, base: splitBase?.cash ?? null },
    { key: "prop", label: "Property & other", color: "var(--color-dim)", val: split.property!, base: splitBase?.property ?? null },
    { key: "debt", label: "Debts", color: "var(--color-down)", val: -split.liabilities, base: splitBase ? -splitBase.liabilities : null },
  ].filter((b) => b.val !== 0 || (b.base ?? 0) !== 0) : []; // an always-empty bucket is just noise
  const segs = buckets.filter((b) => b.key !== "debt" && b.val > 0);
  const segTotal = segs.reduce((s, b) => s + b.val, 0);

  const money = (n: number) => (hidden ? fmtCents(n) : fmtUsd(n));
  const signed = (n: number) => (hidden ? "" : `${n >= 0 ? "+" : "−"}${fmtUsd(Math.abs(n))}`);

  const eye = (
    <button type="button" onClick={() => setHidden(!hidden)} aria-pressed={hidden} aria-label="Hide balances"
            title={hidden ? "Show balances" : "Hide balances"}
            className="-mr-2 -mt-1 w-10 h-10 shrink-0 grid place-items-center rounded-full text-dim hover:text-txt hover:bg-panel2 transition-colors focus-visible:outline-2 focus-visible:outline-up">
      {hidden ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
    </button>
  );

  return (
    <section className="panel hero-card h-full">
      <div>
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-[42px] w-56" />
            <Skeleton className="h-[180px]" />
            <Skeleton className="h-24" />
          </div>
        ) : inRange.length < 2 && (rows?.length ?? 0) < 2 && !hasLive && !liveMode ? (
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-note text-dim">Net worth</div>
              <div className="font-display text-[52px] sm:text-[72px] leading-none text-txt tabular-nums">{totals ? fmtCents(totals.net_worth) : "—"}</div>
              <p className="mt-3 text-body text-dim leading-relaxed max-w-sm">This is day one. Aero saves the number every day, so your line begins tomorrow.</p>
            </div>
            {eye}
          </div>
        ) : (
          <>
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-note text-dim" aria-live="polite">Net worth{cached && <span className="text-dim"> · updating</span>}</div>
                  <div className="font-display text-[46px] sm:text-[72px] leading-[1.02] text-txt [font-variant-numeric:tabular-nums]">
                    {heroVal != null ? <AnimatedNumber value={heroVal} format={fmtCents} instant={scrub != null} />
                      : <Skeleton className="h-[42px] w-56 mt-1" />}
                  </div>
                </div>
                {eye}
              </div>
              <div className="text-note mt-1.5 min-h-4 tabular-nums whitespace-nowrap overflow-hidden text-ellipsis">
                {chg != null && (
                  <span className={chg >= 0 ? "text-up" : "text-down"}>
                    {chg >= 0 ? "▲" : "▼"} {hidden ? "" : `${fmtCents(Math.abs(chg))} `}({Math.abs(pct ?? 0).toFixed(2)}%)
                  </span>
                )}
                {liveMode
                  ? <span className="text-faint ml-1.5">{scrub ? fmtTime(scrub.t, eff as Range) : RANGE_LABEL[eff as Range]}</span>
                  : shownRow && <span className="text-faint ml-1.5">{fmtDate(shownRow.date)}</span>}
              </div>
            </div>

            <div className="mt-3 -ml-1 mr-1.5 relative">
              <PriceChart data={liveMode ? liveChart : chart} range={liveMode ? (eff as Range) : "1Y"} height={220} onScrub={setScrub}
                          ghost={liveMode ? null : ghost?.line} label="Net worth over time" tip />
              {estFrom && (
                // estimated days sit left of this line
                <div aria-hidden className="absolute top-2 bottom-0 border-l border-dashed border-faint/50 pointer-events-none"
                     style={{ left: `${estEnd! * 100}%` }} />
              )}
            </div>
            {estFrom && (
              <p className="px-1 mt-1 text-caption leading-[14px] text-faint truncate">
                {scrubEst ? "Estimated from today’s holdings" : `Estimated before ${fmtDate(estFrom)}`}
              </p>
            )}

            {!liveMode && chart && (
              <div className="px-1 mt-1 flex items-center gap-x-3 gap-y-1 flex-wrap text-note text-dim tabular-nums">
                <button type="button" onClick={toggleBench} aria-pressed={bench}
                        className={`min-h-10 px-3 -ml-2 rounded-full font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-up ${
                          bench ? "bg-up/15 text-up" : "text-dim hover:text-txt"
                        }`}>
                  vs S&amp;P 500
                </button>
                {bench && ghost && (
                  <>
                    <span className="flex items-center gap-1.5">
                      <span className={`w-4 border-t-2 ${(chart.change ?? 0) >= 0 ? "border-up" : "border-down"}`} aria-hidden />You <span className="text-txt font-semibold">{fmtSignedPct(ghost.yours)}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-4 border-t-2 border-dotted border-dim" aria-hidden />S&amp;P 500 <span className="text-txt font-semibold">{fmtSignedPct(ghost.pct)}</span>
                    </span>
                  </>
                )}
                {bench && !ghost && <span>{spy == null ? "Loading the index…" : "No index data for this range right now."}</span>}
              </div>
            )}
            {bench && ghost && !liveMode && (
              <p className="px-1 text-caption leading-[14px] text-faint">
                The dotted line is your {fmtDate(ghost.from)} balance if it had tracked the S&amp;P 500 (SPY). Your line also includes money you added or spent.
              </p>
            )}

            <div role="group" aria-label="Range" className="mt-2 border-t border-edge/60 pt-2 flex justify-between sm:justify-start sm:gap-1">
              {visibleRanges.map((r) => (
                <button key={r.key} onClick={() => pick(r.key)} aria-pressed={eff === r.key}
                        className={`min-h-10 min-w-10 px-1.5 sm:min-w-12 sm:px-3 rounded-full text-caption font-bold transition-colors focus-visible:outline-2 focus-visible:outline-up ${
                          eff === r.key ? "text-txt" : "text-dim hover:text-txt"
                        }`}>
                  {r.label}
                </button>
              ))}
              <Glide className="rounded-full bg-panel2" />
            </div>

            {inRange.length >= 2 && shownRow && (
              <div className="mt-4 border-t border-edge/60 pt-3">
                <div className="text-caption font-bold text-dim mb-2 px-1">What it&apos;s made of</div>
                {split ? (
                  <>
                    <div className="flex gap-0.5 h-2 px-1" aria-hidden>
                      {segs.map((b) => (
                        <div key={b.key} className="rounded-full min-w-[3px]"
                             style={{ flexGrow: b.val / segTotal, flexBasis: 0, background: b.color }} />
                      ))}
                    </div>
                    <ul className="mt-3 space-y-1">
                      {buckets.map((b) => {
                        const d = b.base != null ? b.val - b.base : null;
                        return (
                          <li key={b.key} className="flex items-center gap-2 px-1 py-1.5 text-note">
                            <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: b.color }} aria-hidden />
                            <span className="text-dim truncate">{b.label}</span>
                            <span className="ml-auto text-txt font-bold tabular-nums whitespace-nowrap">{money(b.val)}</span>
                            <span className={`w-20 sm:w-24 text-right tabular-nums text-caption whitespace-nowrap ${
                              d == null || Math.abs(d) < 0.5 ? "text-faint" : d > 0 ? "text-up" : "text-down"
                            }`}>
                              {d == null || Math.abs(d) < 0.5 ? "—" : signed(d) || (d > 0 ? "▲" : "▼")}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <div className="px-1 text-note tabular-nums">
                    <div className="flex justify-between"><span className="text-dim">Assets</span><span className="text-txt font-bold">{money(shownRow.assets)}</span></div>
                    <div className="flex justify-between mt-1"><span className="text-dim">Debts</span><span className="text-txt font-bold">{money(-shownRow.liabilities)}</span></div>
                    {firstSplit && <p className="text-note text-dim mt-2">Split starts {fmtDate(firstSplit.date)}</p>}
                  </div>
                )}
              </div>
            )}

            {rebuiltTo && (
              <p className="text-note text-dim mt-3 px-1">
                Days before {fmtDate(rebuiltTo)} were rebuilt from backups at that day&apos;s prices.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
