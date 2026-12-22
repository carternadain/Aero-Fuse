"use client";

// "Can I afford it?": type a price and see what it does to your cash over the next five weeks,
// after the paychecks, bills and everyday spending already in your plan.

import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { afford, cashPath, whenWords, type Ahead, type CashDay } from "@/lib/ahead";
import { navigate } from "@/lib/bus";
import { localToday } from "@/lib/categories";
import { parseAmount } from "./AutoInvest";
import { money, upcomingDate } from "./cashShared";
import Skeleton from "./Skeleton";
import { Empty, Sheet } from "./ui";

const W = 360, H = 112, PAD = 6;

/** Cash now (faint) and cash if you buy it (solid), on one scale, with $0 marked when it's in view. */
function Paths({ path, price, no }: { path: CashDay[]; price: number; no: boolean }) {
  const vals = path.flatMap((p) => [p.cash, p.cash - price]);
  const hi = Math.max(...vals), lo = Math.min(0, ...vals), k = (H - PAD * 2) / (hi - lo || 1);
  const x = (i: number) => (i / (path.length - 1)) * W, y = (v: number) => PAD + (hi - v) * k;
  const step = (off: number) => path.map((p, i) => (i ? `H${x(i).toFixed(1)}V${y(p.cash - off).toFixed(1)}` : `M0 ${y(p.cash - off).toFixed(1)}`)).join("");
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full h-28" role="img"
           aria-label={price ? "Your cash over the next five weeks, with and without this purchase" : "Your cash over the next five weeks"}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--color-edge2)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <path d={step(0)} fill="none" stroke={price ? "var(--color-faint)" : "var(--color-up)"} strokeWidth="2" strokeDasharray={price ? "3 4" : undefined} vectorEffect="non-scaling-stroke" />
        {price > 0 && <path d={step(price)} fill="none" stroke={no ? "var(--color-down)" : "var(--color-up)"} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />}
      </svg>
      <figcaption className="flex justify-between mt-1.5 text-caption text-dim">
        <span>Today</span>
        {price > 0 && <span className="flex items-center gap-3">
          <span className="flex items-center gap-1.5"><span aria-hidden className="w-4 border-t-2 border-dashed border-faint" />Without it</span>
          <span className="flex items-center gap-1.5"><span aria-hidden className={`w-4 border-t-2 ${no ? "border-down" : "border-up"}`} />With it</span>
        </span>}
        <span>{upcomingDate(path[path.length - 1].date).replace(/^\w+, /, "")}</span>
      </figcaption>
    </figure>
  );
}

const span = (m: number) => {
  const [n, unit] = m >= 23.5 ? [m / 12, "year"] : [m, "month"];
  const s = n < 9.5 ? n.toFixed(1).replace(/\.0$/, "") : String(Math.round(n));
  return `${s} ${unit}${s === "1" ? "" : "s"}`;
};

export default function Afford({ onClose }: { onClose: () => void }) {
  const [d, setD] = useState<Ahead | null>(null);
  const [failed, setFailed] = useState(false);
  const [raw, setRaw] = useState("");
  const load = () => { setFailed(false); api.get<Ahead>(`/api/ahead?money=true&days=35&today=${localToday()}`).then(setD).catch(() => setFailed(true)); };
  useEffect(load, []);

  const path = useMemo(() => (d ? cashPath(d) : []), [d]);
  const a = parseAmount(raw), price = raw.trim() && a.value ? a.value : 0;
  const v = path.length && price ? afford(path, price, d!.spending) : null;
  const months = d && d.left > 0 ? price / d.left : null;

  return (
    <Sheet title="Can I afford it?" onClose={onClose}>
      <div className="sheet-body">
        {!d ? (failed ? <Empty retry={load}>Couldn&apos;t load your cash.</Empty> : <Skeleton className="h-64" />)
        : !d.cash ? (
          <Empty action={{ label: "Set up cash", onClick: () => { onClose(); navigate({ tab: "wealth", anchor: "sec-cash" }); } }}>
            Tell Aero where your paychecks land and what your bills are, and it can answer this for you.
          </Empty>
        ) : (
          <>
            <label className="field-wrap">
              <span className="field-label">What does it cost?</span>
              <input className="field tabular-nums !text-[28px] !py-2.5 font-display" inputMode="decimal" placeholder="$0" autoComplete="off" autoFocus
                     value={raw} aria-invalid={!!raw.trim() && !!a.error} onChange={(e) => setRaw(e.target.value)} />
            </label>
            <div aria-live="polite" className="min-h-[92px]">
              {!v ? (
                <p className="text-head text-dim leading-relaxed">{raw.trim() && a.error ? a.error
                  : <>You have {money(d.cash.balance)} in {d.cash.name}. Type a price to see how the next five weeks would look.</>}</p>
              ) : (
                <>
                  <p className={`font-display text-[28px] leading-tight ${v.tone === "no" ? "text-down" : "text-txt"}`}>
                    {v.tone === "yes" ? "Yes, comfortably." : v.tone === "tight" ? "Yes, but it gets tight." : v.from ? `Not yet. Wait until ${upcomingDate(v.from)}.` : "Not from this account."}
                  </p>
                  <p className="mt-1.5 text-head text-dim leading-relaxed tabular-nums">
                    {v.tone === "no"
                      ? <>Buying today would leave you <b className="text-txt">{money(Math.round(-v.low.cash))}</b> short {whenWords(v.low.date, d.start)}.</>
                      : <>Your lowest day would be <b className="text-txt">{money(Math.round(v.low.cash))}</b> {whenWords(v.low.date, d.start)}.</>}
                    {v.tone === "no" && d.savings >= 1 && <> You also have {money(d.savings)} in other cash accounts.</>}
                    {months != null && months >= 0.1 && <> It&apos;s {months < 0.95 ? `${Math.round(months * 100)}% of what you have left in a month` : `about ${span(months)} of what you have left over`}.</>}
                  </p>
                </>
              )}
            </div>
            <Paths path={path} price={price} no={v?.tone === "no"} />
            <p className="text-note text-dim leading-relaxed">
              Counts the paychecks, bills and transfers in your plan{d.spending > 0 ? `, and about ${money(Math.round(d.spending / 30.4))} a day of everyday spending from your budget` : ". Set a budget to count everyday spending too"}.
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}
