"use client";

// One option you hold: what it's worth, and what it makes or loses by its last day.
// Stocks and coins open the ticker page instead (TickerSheet).

import { useEffect, useState } from "react";
import { api, fmtPct, fmtPrice } from "@/lib/api";
import { useLive, type LiveHolding } from "@/lib/live";
import { fmtCents } from "@/lib/privacy";
import { PayoffChart, PayoffTable, breakevenOf, type Payoff } from "./PayoffChart";
import Position, { Line, sumUp } from "./Position";
import Skeleton from "./Skeleton";
import { Sheet } from "./ui";

interface Under { underlying: string; underlying_price: number | null }

/** "NVDA280121C00200000" -> its last day, strike and side. */
function contract(occ: string): { expiry: Date; strike: number; right: "call" | "put" } | null {
  const m = occ.match(/(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  return m ? { expiry: new Date(2000 + +m[1], +m[2] - 1, +m[3]), right: m[4] === "C" ? "call" : "put", strike: +m[5] / 1000 } : null;
}

const longDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default function OptionDetail({ holding, onClose }: { holding: LiveHolding; onClose: () => void }) {
  const { holdings } = useLive();
  const [under, setUnder] = useState<Under | null | undefined>(undefined); // the stock it's on; null = no price for it

  useEffect(() => {
    let alive = true;
    api.get<{ rows: { symbol: string; option: Under | null }[] }>("/api/exits?kind=option")
      .then((r) => { if (alive) setUnder(r.rows.find((x) => x.symbol === holding.symbol)?.option ?? null); })
      .catch(() => { if (alive) setUnder(null); });
    return () => { alive = false; };
  }, [holding.symbol]);

  const same = holdings.filter((h) => h.symbol === holding.symbol && h.kind === "option");
  const lots = same.length ? same : [holding];
  const { qty, cost } = sumUp(lots);
  const opt = contract(holding.symbol);
  const days = opt ? Math.ceil((opt.expiry.getTime() - Date.now()) / 86_400_000) : 0;

  // What you paid per share of the contract; today's price stands in when the cost isn't saved
  const paid = cost && qty ? cost / qty / holding.multiplier : holding.price;
  const pay: Payoff | null = opt && under?.underlying_price && paid
    ? { symbol: under.underlying, strike: opt.strike, right: opt.right, paid, contracts: qty, spot: under.underlying_price } : null;
  const be = pay ? breakevenOf(pay) : 0;
  const need = pay ? (be / pay.spot - 1) * 100 : 0;
  const past = pay?.right === "call" ? need <= 0 : need >= 0;
  const d = holding.change_1d;

  return (
    <Sheet tall title={holding.display} sub={opt ? `Option, a ${opt.right}` : "Option"} onClose={onClose}>
      <div className="px-4">
        <div className="font-display text-[44px] leading-tight text-txt tabular-nums">{holding.price != null ? `$${fmtPrice(holding.price)}` : "—"}</div>
        <p className="text-note text-dim tabular-nums">
          {d != null && <span className={d >= 0 ? "text-up" : "text-down"}>{d >= 0 ? "▲" : "▼"} {fmtPct(Math.abs(d), 2).replace("+", "")} today. </span>}
          {holding.price != null && <>A contract is {fmtCents(holding.price * holding.multiplier)}.</>}
        </p>
      </div>
      <Position lots={lots} all={holdings}>
        {opt && <Line k="Last day" v={`${longDay(opt.expiry)}, ${days > 0 ? `${days} day${days === 1 ? "" : "s"} left` : "today"}`} tone={days < 60 ? "text-down" : undefined} />}
      </Position>
      <div className="px-4 pt-3 pb-6">
        {pay && opt ? (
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
    </Sheet>
  );
}
