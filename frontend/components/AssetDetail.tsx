"use client";

import { useEffect, useState } from "react";
import { Bell, Lightbulb } from "lucide-react";
import { openAlerts, openTicker } from "@/lib/bus";
import StarButton from "./StarButton";
import StatTile, { StatRow } from "./StatTile";
import Skeleton from "./Skeleton";
import { PayoffChart, PayoffTable, breakevenOf, type Payoff } from "./PayoffChart";
import { SHEET_BTN, Sheet } from "./ui";
import { api, fmtMove, fmtPct, fmtPrice } from "@/lib/api";
import { fmtCents, fmtQty, isHidden } from "@/lib/privacy";
import PriceChart, { ASSET_RANGES, ChartModeToggle, POLL_MS, PositionNote, RANGE_LABEL, RangeTabs, fmtTime, useChartMode, type ChartData, type Range } from "./PriceChart";

export interface LiveHolding {
  id: number;
  symbol: string;
  display: string;
  kind: "crypto" | "stock" | "option";
  qty: number;
  multiplier: number;
  cost_basis: number | null;
  label: string;
  note?: string;
  price: number | null;
  change_1d: number | null;
  value: number | null;
  pnl: number | null;
}

function occInfo(occ: string): { expiry: Date; strike: number; right: string } | null {
  const m = occ.match(/(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  return m ? { expiry: new Date(2000 + +m[1], +m[2] - 1, +m[3]), right: m[4] === "C" ? "Call" : "Put", strike: +m[5] / 1000 } : null;
}

const longDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function Line({ k, v, tone }: { k: string; v: React.ReactNode; tone?: string }) {
  return (
    <div className="py-2.5 flex justify-between gap-3">
      <dt className="text-dim">{k}</dt>
      <dd className={`tabular-nums font-semibold text-right ${tone ?? "text-txt"}`}>{v}</dd>
    </div>
  );
}

/** Full-screen (phone) / centered (desktop) sheet: live chart + your position in this asset. */
export default function AssetDetail({
  holding, all, portfolioTotal, onClose,
}: {
  holding: LiveHolding;
  all: LiveHolding[];        // every holding, to combine the same symbol across accounts
  portfolioTotal: number;
  onClose: () => void;
}) {
  const [range, setRange] = useState<Range>("1D");
  const [data, setData] = useState<ChartData | null>(null);
  const [scrub, setScrub] = useState<{ t: number; p: number } | null>(null);
  const [mode, setMode] = useChartMode();
  const isOption = holding.kind === "option";
  const [under, setUnder] = useState<{ underlying: string; underlying_price: number | null } | null | undefined>(undefined); // the stock an option is on

  useEffect(() => {
    if (!isOption) return;
    let alive = true;
    api.get<{ rows: { symbol: string; option: { underlying: string; underlying_price: number | null } | null }[] }>("/api/exits?kind=option")
      .then((r) => { if (alive) setUnder(r.rows.find((x) => x.symbol === holding.symbol)?.option ?? null); })
      .catch(() => { if (alive) setUnder(null); });
    return () => { alive = false; };
  }, [isOption, holding.symbol]);

  useEffect(() => {
    if (isOption) return;
    let alive = true;
    const load = () =>
      api.get<ChartData>(`/api/chart/${holding.kind}/${encodeURIComponent(holding.symbol)}?range=${range}${mode === "candles" ? "&candles=1" : ""}`)
        .then((d) => { if (alive) setData(d); })
        .catch(() => { if (alive) setData((d) => d ?? { points: [], baseline: null, change: null, change_pct: null }); });
    setData((d) => (d && mode === "candles" && !d.candles ? d : null)); // keep the line up while candles load
    load();
    const ms = POLL_MS[range];
    const t = ms ? setInterval(load, ms) : undefined;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [holding.kind, holding.symbol, range, isOption, mode]);

  const same = all.filter((h) => h.symbol === holding.symbol && h.kind === holding.kind);
  const qty = same.reduce((t, h) => t + h.qty, 0);
  const value = same.reduce((t, h) => t + (h.value ?? 0), 0);
  const cost = same.every((h) => h.cost_basis) ? same.reduce((t, h) => t + h.qty * (h.cost_basis ?? 0) * h.multiplier, 0) : null;
  const todayUsd = holding.change_1d != null ? value - value / (1 + holding.change_1d / 100) : null;

  const pts = data?.points ?? [];
  const last = pts.length ? pts[pts.length - 1].p : holding.price;
  const shown = scrub?.p ?? last;
  const base = data?.baseline ?? null;
  const chg = shown != null && base != null ? shown - base : null;
  const pct = chg != null && base ? (chg / base) * 100 : null;
  const opt = isOption ? occInfo(holding.symbol) : null;
  const days = opt ? Math.ceil((opt.expiry.getTime() - Date.now()) / 86_400_000) : null;

  const gain = cost != null ? value - cost : null;
  const unit = isOption ? (qty === 1 ? "contract" : "contracts") : holding.kind === "crypto" ? holding.symbol : qty === 1 ? "share" : "shares";
  // What you paid per share of the contract; today's price stands in when the cost isn't saved
  const paid = cost && qty ? cost / qty / holding.multiplier : holding.price;
  const pay: Payoff | null = opt && under?.underlying_price && paid
    ? { symbol: under.underlying, strike: opt.strike, right: opt.right === "Call" ? "call" : "put", paid, contracts: qty, spot: under.underlying_price } : null;
  const be = pay ? breakevenOf(pay) : null;
  const need = pay && be != null ? (be / pay.spot - 1) * 100 : null;
  const past = need != null && (pay!.right === "call" ? need <= 0 : need >= 0);

  const position = (
    <section className="px-4 mt-5 pb-4" aria-label="Your position">
      <h3 className="text-head font-bold text-txt mb-2">Your position</h3>
      <div className="rounded-xl border border-edge overflow-hidden">
        <StatRow className="border-b-0">
          <StatTile label="Worth" value={fmtCents(value)} note={`${fmtQty(qty)} ${unit}`} />
          {gain != null && cost ? (
            <StatTile label={gain >= 0 ? "You're up" : "You're down"} tone={gain >= 0 ? "up" : "down"}
                      value={isHidden() ? fmtPct((gain / cost) * 100) : fmtCents(Math.abs(gain))}
                      note={isHidden() ? undefined : fmtPct((gain / cost) * 100)} />
          ) : <StatTile label="Gain" value="—" note="No cost saved" />}
          <StatTile label="Today" tone={todayUsd == null || Math.abs(todayUsd) < 0.005 ? undefined : todayUsd > 0 ? "up" : "down"}
                    value={todayUsd == null ? "—" : isHidden() ? fmtPct(holding.change_1d ?? 0) : `${todayUsd >= 0.005 ? "+" : todayUsd <= -0.005 ? "−" : ""}${fmtCents(Math.abs(todayUsd))}`} />
          <StatTile label="Of your holdings" value={portfolioTotal ? `${((value / portfolioTotal) * 100).toFixed(1)}%` : "—"} />
        </StatRow>
      </div>
      <dl className="mt-2 divide-y divide-edge text-body">
        {opt && <Line k="Last day" v={`${longDay(opt.expiry)}, ${days! > 0 ? `${days} days left` : "today"}`} tone={days! < 60 ? "text-down" : undefined} />}
        {same.length > 1
          ? same.map((h) => <Line key={h.id} k={h.label} v={`${fmtQty(h.qty)} · ${fmtCents(h.value ?? 0)}`} />)
          : <Line k="Account" v={holding.label || "Not set"} />}
      </dl>
    </section>
  );

  return (
    <Sheet tall title={holding.display} onClose={onClose}
           sub={holding.note || (holding.kind === "stock" ? "Stock / ETF" : holding.kind === "crypto" ? "Crypto" : "Option")}
           actions={!isOption && <>
             <StarButton symbol={holding.symbol} kind={holding.kind as "stock" | "crypto"} size={17} className={SHEET_BTN} />
             <button className={SHEET_BTN} title="Price alert" aria-label="Price alert"
                     onClick={() => openAlerts({ symbol: holding.symbol, kind: holding.kind as "stock" | "crypto", price: holding.price ?? undefined })}>
               <Bell size={17} />
             </button>
             <button className={SHEET_BTN} title="Why it moves: score, trend, earnings" aria-label="Why it moves"
                     onClick={() => { onClose(); openTicker({ symbol: holding.symbol, kind: holding.kind as "stock" | "crypto" }); }}>
               <Lightbulb size={17} />
             </button>
           </>}>
        <div className="px-4">
          <div className="font-display text-[44px] leading-tight text-txt [font-variant-numeric:tabular-nums]">
            {shown != null ? `$${fmtPrice(shown)}` : "—"}
          </div>
          <div className="text-note h-4 tabular-nums">
            {chg != null ? (
              <span className={chg >= 0 ? "text-up" : "text-down"}>
                {chg >= 0 ? "▲" : "▼"} ${fmtMove(chg, shown)} ({Math.abs(pct ?? 0).toFixed(2)}%)
              </span>
            ) : holding.change_1d != null && (
              <span className={holding.change_1d >= 0 ? "text-up" : "text-down"}>
                {holding.change_1d >= 0 ? "▲" : "▼"} {Math.abs(holding.change_1d).toFixed(2)}%
              </span>
            )}
            <span className="text-dim ml-1.5">{scrub ? fmtTime(scrub.t, range) : isOption ? `today. A contract is ${fmtCents((holding.price ?? 0) * holding.multiplier)}` : RANGE_LABEL[range]}</span>
          </div>
        </div>

        {isOption && position}
        <div className="mt-3">
          {isOption ? (
            <div className="px-4 pb-6">
              {pay && opt && be != null && need != null ? (
                <>
                  <h3 className="text-head font-bold text-txt">If you hold it to {longDay(opt.expiry)}</h3>
                  <p className="mt-1 text-body text-dim tabular-nums">
                    {past ? <>{pay.symbol} is already past your break even of <b className="text-txt">${fmtPrice(be)}</b>.</>
                      : <>{pay.symbol} has to {pay.right === "call" ? "rise" : "fall"} <b className="text-txt">{Math.abs(need).toFixed(0)}%</b> to ${fmtPrice(be)} for you to break even.</>}
                    {cost == null && " This uses today's price, because what you paid isn't saved."}
                  </p>
                  <div className="mt-2 mb-4"><PayoffChart o={pay} when={longDay(opt.expiry)} hide /></div>
                  <PayoffTable o={pay} hide />
                </>
              ) : under === undefined ? <Skeleton className="h-64 rounded-xl" />
                : <p className="text-body text-dim">The stock&apos;s price isn&apos;t in right now, so there&apos;s no profit chart yet.</p>}
            </div>
          ) : (
            <>
              <PriceChart data={data} range={range} height={240} onScrub={setScrub} mode={mode} label={`${holding.symbol} price, ${RANGE_LABEL[range].toLowerCase()}`} />
              <div className="pl-2 pr-1 mt-2 border-t border-edge/60 pt-1 flex items-center gap-1">
                <div className="flex-1 min-w-0"><RangeTabs value={range} onChange={setRange} ranges={ASSET_RANGES} /></div>
                <ChartModeToggle mode={mode} onChange={setMode} />
              </div>
              <PositionNote data={data} price={data?.points?.length ? data.points[data.points.length - 1].p : holding.price ?? null} />
            </>
          )}
        </div>

        {!isOption && position}
    </Sheet>
  );
}
