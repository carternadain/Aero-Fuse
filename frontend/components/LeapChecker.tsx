"use client";

// LEAP checker, in the order you'd ask: which contract, what it costs and needs, what it could make.
// The trader's numbers (volatility, delta, open interest) wait behind "Contract details". Stocks/ETFs only.

import { useEffect, useMemo, useState } from "react";
import InfoTip from "./InfoTip";
import Skeleton from "./Skeleton";
import { api, fmtPrice } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { RISK_BUY, RISK_SELL } from "./CheckTicker";
import { PayoffChart, PayoffTable, type Payoff } from "./PayoffChart";
import Select from "./Select";
import { Disclosure } from "./ui";

interface Contract {
  strike: number; label: string; default: boolean;
  bid: number | null; ask: number | null; premium: number; cost: number;
  breakeven: number; move_pct: number; iv: number | null; odds: number | null;
  delta: number | null; open_interest: number | null;
}
interface LeapResponse {
  available: boolean; symbol: string; spot?: number;
  expiries?: { date: string; days: number }[]; expiry?: string; days?: number; is_leap?: boolean;
  contracts?: Contract[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ymd = (d: string) => d.split("-").map(Number);
const fmtLong = (d: string) => { const [y, m, day] = ymd(d); return `${MONTHS[m - 1]} ${day}, ${y}`; };
const usd = (v: number) => `$${fmtPrice(v)}`;
const usdWhole = (v: number) => `${v < 0 ? "−" : ""}$${Math.round(Math.abs(v)).toLocaleString("en-US")}`;
const usdStrike = (v: number) => (Number.isInteger(v) ? `$${v.toLocaleString("en-US")}` : usd(v));
const compact = (n: number) => (n >= 1e4 ? `${Number((n / 1e3).toFixed(n >= 1e5 ? 0 : 1))}K` : n.toLocaleString("en-US"));
const LABEL_NAME: Record<string, string> = { "10% ITM": "10% below", ATM: "Today", "10% OTM": "10% above", "20% OTM": "20% above" };

/** The one line tying the option to the long-term risk read. */
function riskRead(r: number | null): { text: string; tone: string } | null {
  if (r == null) return null;
  if (r < RISK_BUY) return { text: "Long-term risk is low: a decent time to start.", tone: "bg-up" };
  if (r < 50) return { text: "Long-term risk is fair: no discount, but no rush either.", tone: "bg-dim" };
  if (r < RISK_SELL) return { text: "Long-term risk is warm: a dip would get you a cheaper entry.", tone: "bg-amber" };
  return { text: "Long-term risk is high: you'd be paying up near a top.", tone: "bg-down" };
}

function Fact({ k, children, note }: { k: string; children: React.ReactNode; note: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-note text-dim">{k}</dt>
      <dd className="mt-0.5 text-title sm:text-[22px] leading-tight font-bold tabular-nums text-txt">{children}</dd>
      <dd className="mt-0.5 text-note text-dim leading-snug tabular-nums">{note}</dd>
    </div>
  );
}

const Step = ({ children }: { children: React.ReactNode }) => <h4 className="text-body font-bold text-txt">{children}</h4>;

export default function LeapChecker({ symbol, price, longRisk }: { symbol: string; price: number | null; longRisk: number | null }) {
  const [data, setData] = useState<LeapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expiry, setExpiry] = useState<string | null>(null);   // null = server default (furthest)
  const [pick, setPick] = useState<string | null>(null);       // chip label, so it survives an expiry change
  const [more, setMore] = useState(false);

  useEffect(() => { setExpiry(null); setPick(null); setData(null); }, [symbol]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get<LeapResponse>(`/api/leaps/${encodeURIComponent(symbol)}${expiry ? `?expiry=${expiry}` : ""}`)
      .then((r) => live && setData(r))
      .catch(() => live && setData({ available: false, symbol }))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [symbol, expiry]);

  const fresh = data && data.symbol === symbol.toUpperCase() ? data : null;

  const contracts = useMemo(() => fresh?.contracts ?? [], [fresh]);
  const c = contracts.find((x) => x.label === pick) ?? contracts.find((x) => x.default) ?? contracts[0] ?? null;
  const spot = fresh?.spot ?? price;
  const expiries = fresh?.expiries ?? [];
  const read = riskRead(longRisk);
  const thin = c?.open_interest != null && c.open_interest < 100;
  const o: Payoff | null = c && spot != null ? { symbol: fresh!.symbol, strike: c.strike, right: "call", paid: c.premium, contracts: 1, spot } : null;

  return (
    <section id="sec-leap" aria-label="LEAP call" className="px-4 py-4 border-t border-edge scroll-mt-28">
      <div className="flex items-center justify-between gap-2 -my-1.5">
        <h3 className="text-title font-bold text-txt">LEAP call</h3>
        <InfoTip topic="the LEAP checker" className="w-10 h-10 justify-center">
          <p>A LEAP is a call option that expires more than about 9 months out. You pay up front, and that is the most you can lose.</p>
          <p>The cost is the middle of the bid and ask (the last trade if there is no quote), times 100 shares. Break even is the strike plus that cost per share: where the stock has to be on the last day for you to get your money back.</p>
          <p>Chance of profit is an estimate: a lognormal model using the option&apos;s own implied volatility and a 4% interest rate. It treats the option as European, ignores dividends and the volatility smile, and is not a forecast.</p>
          <p>Prices from Yahoo Finance, refreshed every 15 minutes at most. Not financial advice.</p>
        </InfoTip>
      </div>
      <p className="text-body text-dim">A bet that {symbol} is much higher a year or two from now.</p>

      {!fresh && loading ? (
        <div className="mt-4 space-y-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-[220px] w-full" /></div>
      ) : !fresh?.available || !c || !o || spot == null ? (
        <p className="mt-3 text-body text-dim">No option prices for {symbol} right now.</p>
      ) : (
        <div className={`mt-4 divide-y divide-edge motion-safe:transition-opacity ${loading ? "opacity-60" : ""}`}>
          {/* 1. The contract */}
          <div className="pb-4 grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4">
            <label className="field-wrap">
              <span className="field-label">Expires</span>
              <Select value={fresh.expiry!} onChange={setExpiry} className="field !min-h-12">
                {expiries.map((e) => <option key={e.date} value={e.date}>{fmtLong(e.date)}</option>)}
              </Select>
            </label>
            <div className="field-wrap">
              <span className="field-label" id="leap-strike">Right to buy at</span>
              <div role="radiogroup" aria-labelledby="leap-strike" className="grid grid-cols-4 gap-1.5">
                {contracts.map((k) => (
                  <button key={k.strike} type="button" role="radio" aria-checked={k === c} onClick={() => { haptic(); setPick(k.label); }}
                          className={`min-w-0 min-h-12 rounded-xl border px-1 py-1 flex flex-col items-center justify-center leading-tight tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan ${
                            k === c ? "border-up/60 bg-up/15 text-txt" : "border-edge2 text-dim hover:text-txt"}`}>
                    <span className="text-body font-bold">{usdStrike(k.strike)}</span>
                    <span className="text-caption">{LABEL_NAME[k.label] ?? k.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2. What it asks of you */}
          <div className="py-4">
            <dl className="grid grid-cols-3 gap-3">
              <Fact k="You pay" note="Most you can lose">{usdWhole(c.cost)}</Fact>
              <Fact k="Break even" note={c.move_pct > 0 ? `Needs +${c.move_pct.toFixed(0)}%` : "Already above it"}>{usdStrike(Math.round(c.breakeven * (c.breakeven < 20 ? 100 : 1)) / (c.breakeven < 20 ? 100 : 1))}</Fact>
              <Fact k="Chance of profit" note="Estimate">{c.odds != null ? `${Math.round(c.odds * 100)}%` : "—"}</Fact>
            </dl>
            {(read || !fresh.is_leap || thin) && (
              <ul className="mt-3 space-y-1 text-body leading-snug text-txt">
                {read && <li className="flex items-start gap-2"><span className={`mt-[7px] size-2 rounded-full shrink-0 ${read.tone}`} aria-hidden />{read.text}</li>}
                {!fresh.is_leap && <li className="flex items-start gap-2"><span className="mt-[7px] size-2 rounded-full shrink-0 bg-amber" aria-hidden />Under 9 months out, so not a true LEAP.</li>}
                {thin && <li className="flex items-start gap-2"><span className="mt-[7px] size-2 rounded-full shrink-0 bg-amber" aria-hidden />Few people trade this one, so you may pay more to get in and out.</li>}
              </ul>
            )}
          </div>

          {/* 3. What it could pay */}
          <div className="py-4 space-y-2">
            <Step>What one contract could make</Step>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px] lg:gap-6 lg:items-center">
              <PayoffChart o={o} when={fmtLong(fresh.expiry!)} />
              <PayoffTable o={o} />
            </div>
          </div>

          {/* 4. The rest, for when you want it */}
          <div className="pt-1 -mb-2">
            <button type="button" aria-expanded={more} onClick={() => { haptic(); setMore(!more); }}
                    className="w-full min-h-11 flex items-center justify-between text-body font-semibold text-dim hover:text-txt rounded-lg focus-visible:outline-2 focus-visible:outline-cyan">
              Contract details <Disclosure open={more} />
            </button>
            {more && (
              <dl className="pb-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-body tabular-nums">
                {([
                  ["Buy and sell quotes", c.bid != null && c.ask != null ? `${usd(c.bid)} to ${usd(c.ask)}` : "—"],
                  ["Implied volatility", c.iv != null ? `${Math.round(c.iv * 100)}%` : "—"],
                  ["Moves per $1 in the stock", c.delta != null ? `$${c.delta.toFixed(2)}` : "—"],
                  ["Open contracts", c.open_interest != null ? compact(c.open_interest) : "—"],
                ] as const).map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-note text-dim">{k}</dt><dd className="font-semibold text-txt">{v}</dd></div>)}
              </dl>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
