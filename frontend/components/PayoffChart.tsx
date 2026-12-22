"use client";

// What an option makes or loses if you hold it to its last day. The green side is profit, the red side is
// loss, and the two prices that matter (now, and where you break even) are named on the chart.
// Drag or point anywhere to try a price. Used by the LEAP checker and by the options you hold.

import { useEffect, useId, useRef, useState } from "react";
import { fmtPrice, fmtPct } from "@/lib/api";
import { isHidden } from "@/lib/privacy";

export interface Payoff { symbol: string; strike: number; right: "call" | "put"; paid: number; contracts: number; spot: number }

const usd = (v: number) => `$${fmtPrice(v)}`;
const whole = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}$${Math.round(Math.abs(v)).toLocaleString("en-US")}`;
const axis = (v: number) => { const a = Math.abs(v), s = v > 0 ? "+" : v < 0 ? "−" : ""; return a >= 1000 ? `${s}$${Number((a / 1000).toFixed(a >= 10_000 ? 0 : 1))}k` : `${s}$${Math.round(a)}`; };

export const breakevenOf = (o: Payoff) => (o.right === "call" ? o.strike + o.paid : o.strike - o.paid);
const plAt = (o: Payoff, x: number) => (Math.max(o.right === "call" ? x - o.strike : o.strike - x, 0) - o.paid) * 100 * o.contracts;
const pctAt = (o: Payoff, x: number) => (plAt(o, x) / (o.paid * 100 * o.contracts)) * 100;
const clampPct = (n: number) => Math.min(96, Math.max(4, n));

export function PayoffChart({ o, when, hide = false }: { o: Payoff; when: string; hide?: boolean }) {
  const be = breakevenOf(o);
  const x0 = Math.max(0, Math.min(o.spot, o.strike, be) * 0.7), x1 = Math.max(o.spot, o.strike, be) * 1.45;
  const lose = -o.paid * 100 * o.contracts;
  const hi0 = Math.max(plAt(o, x0), plAt(o, x1));
  const room = (hi0 - lose) * 0.08;
  const lo = lose - room, hi = hi0 + room;
  const xp = (x: number) => ((x - x0) / (x1 - x0)) * 100;
  const yp = (y: number) => ((hi - y) / (hi - lo)) * 100;
  const zero = yp(0);
  const pts = [x0, o.strike, x1].map((x) => `${xp(x).toFixed(3)},${yp(plAt(o, x)).toFixed(3)}`);
  const line = `M${pts.join(" L")}`;
  const area = `${line} L100,${zero} L0,${zero} Z`;
  const gid = `pay${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const plot = useRef<HTMLDivElement>(null);
  const [x, setX] = useState<number | null>(null);
  useEffect(() => setX(null), [o.symbol, o.strike, o.paid, o.right]);

  const at = (clientX: number) => {
    const r = plot.current?.getBoundingClientRect();
    if (r?.width) setX(x0 + Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (x1 - x0));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const cur = x ?? o.spot, step = (x1 - x0) / 50;
    const next = e.key === "ArrowLeft" ? cur - step : e.key === "ArrowRight" ? cur + step : e.key === "Home" ? x0 : e.key === "End" ? x1 : null;
    if (next == null) return;
    e.preventDefault();
    setX(Math.min(x1, Math.max(x0, next)));
  };
  // In "hide balances" mode the percent says the same thing without the size of the position
  const say = (v: number) => (hide && isHidden() ? fmtPct(pctAt(o, v), 0) : whole(plAt(o, v)));
  const yLabel = (v: number) => (hide && isHidden() ? fmtPct((v / -lose) * 100, 0) : axis(v));
  const topTick = (o.right === "call" ? plAt(o, x1) : plAt(o, x0));
  const pl = x != null ? plAt(o, x) : null;

  return (
    <div>
      <p className="min-h-10 text-body leading-snug text-dim tabular-nums" aria-live="polite">
        {x != null && pl != null ? (
          <>If {o.symbol} ends at <b className="text-txt">{usd(x)}</b> you {pl >= 0 ? "make" : "lose"}{" "}
            <b className={pl >= 0 ? "text-up" : "text-down"}>{say(x).replace(/^[+−]/, "")}</b>{!(hide && isHidden()) && ` (${fmtPct(pctAt(o, x), 0)})`}</>
        ) : (
          <>Above the line is profit. Slide across to try a price for {when}.</>
        )}
      </p>
      <div className="mt-1 flex gap-2">
        <div className="relative w-12 shrink-0 h-[190px] sm:h-[220px] text-right text-caption text-dim tabular-nums" aria-hidden>
          <div className="absolute inset-x-0 top-6 bottom-6">
            {[topTick, 0, lose].map((v) => <span key={v} className="absolute right-0 -translate-y-1/2 whitespace-nowrap" style={{ top: `${yp(v)}%` }}>{v === 0 ? "$0" : yLabel(v)}</span>)}
          </div>
        </div>
        <div data-noswipe tabIndex={0} role="img" onKeyDown={onKey} onBlur={() => setX(null)}
             aria-label={`Profit or loss on ${when}. You break even at ${usd(be)}. ${o.right === "call" ? "Below" : "Above"} ${usd(o.strike)} you lose all of what you paid. Use the arrow keys to try prices.`}
             className="relative flex-1 min-w-0 h-[190px] sm:h-[220px] select-none rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan">
          <span className="absolute top-0 whitespace-nowrap text-caption font-semibold text-txt tabular-nums" aria-hidden
                style={{ left: `${xp(be)}%`, transform: `translateX(-${clampPct(xp(be)) > 70 ? 80 : 50}%)` }}>Break even {usd(be)}</span>
          <div ref={plot} className="absolute inset-x-0 top-6 bottom-6 overflow-hidden rounded-md bg-panel2/30" aria-hidden>
            <svg className="absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
              <defs>
                <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
                  <stop offset={zero / 100} style={{ stopColor: "var(--color-up)" }} />
                  <stop offset={zero / 100} style={{ stopColor: "var(--color-down)" }} />
                </linearGradient>
              </defs>
              <path d={area} fill={`url(#${gid})`} opacity={0.22} />
              <line x1="0" x2="100" y1={zero} y2={zero} stroke="var(--color-faint)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <path d={line} fill="none" stroke={`url(#${gid})`} strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
            <div className="absolute inset-y-0 w-px border-l border-dashed border-dim" style={{ left: `${xp(be)}%` }} />
            <div className="absolute inset-y-0 w-px bg-dim" style={{ left: `${xp(o.spot)}%` }} />
            {x != null && pl != null && (
              <>
                <div className="absolute inset-y-0 w-px bg-txt" style={{ left: `${xp(x)}%` }} />
                <span className={`absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-panel ${pl >= 0 ? "bg-up" : "bg-down"}`} style={{ left: `${xp(x)}%`, top: `${yp(pl)}%` }} />
              </>
            )}
          </div>
          <span className="absolute bottom-0 whitespace-nowrap text-caption font-semibold text-txt tabular-nums" aria-hidden
                style={{ left: `${xp(o.spot)}%`, transform: `translateX(-${xp(o.spot) < 15 ? 20 : xp(o.spot) > 85 ? 80 : 50}%)` }}>Now {usd(o.spot)}</span>
          <div className="absolute inset-0 cursor-crosshair" style={{ touchAction: "pan-y" }}
               onPointerDown={(e) => { if (e.pointerType !== "mouse") (e.target as HTMLElement).setPointerCapture(e.pointerId); at(e.clientX); }}
               onPointerMove={(e) => at(e.clientX)}
               onPointerCancel={() => setX(null)}
               onPointerLeave={(e) => { if (e.pointerType === "mouse") setX(null); }} />
        </div>
      </div>
    </div>
  );
}

const MOVES = { call: [-25, 0, 25, 50, 100], put: [25, 0, -25, -50] };

/** The same thing as a short list: five endings and what each one pays. */
export function PayoffTable({ o, hide = false }: { o: Payoff; hide?: boolean }) {
  return (
    <table className="w-full text-body tabular-nums">
      <caption className="sr-only">What you make or lose by where {o.symbol} ends</caption>
      <thead>
        <tr className="text-left text-note text-dim">
          <th scope="col" className="pb-1 font-semibold">If {o.symbol} is</th>
          <th scope="col" className="pb-1 text-right font-semibold">Price</th>
          <th scope="col" className="pb-1 text-right font-semibold">Result</th>
        </tr>
      </thead>
      <tbody>
        {MOVES[o.right].map((mv) => {
          const x = o.spot * (1 + mv / 100), pl = plAt(o, x);
          return (
            <tr key={mv} className="border-t border-edge">
              <th scope="row" className="py-2 text-left font-normal text-txt">{mv === 0 ? "Flat" : mv > 0 ? `Up ${mv}%` : `Down ${-mv}%`}</th>
              <td className="py-2 text-right text-dim">{usd(x)}</td>
              <td className={`py-2 text-right font-bold ${pl >= 0 ? "text-up" : "text-down"}`}>{hide && isHidden() ? fmtPct(pctAt(o, x), 0) : whole(pl)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
