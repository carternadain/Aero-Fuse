"use client";

// Futures tab: which way Bitcoin leans today and why, how those calls have done, your own
// Toobit results and habits, a short market brief with the day's free research, and the
// liquidation map. The lean comes from backend/futures.py and is never a trade signal.

import { useCallback, useEffect, useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Check, ChevronDown, Compass, ExternalLink, Minus, Newspaper, UserRound, X } from "lucide-react";
import { api, fmtPct, timeAgo } from "@/lib/api";
import { haptic, navigate } from "@/lib/bus";
import { isHidden, MASK } from "@/lib/privacy";
import { later } from "@/lib/later";
import InfoTip from "./InfoTip";
import Panes from "./Panes";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import TradeSizer from "./TradeSizer";
import { CardBoundary, Empty, RefreshButton } from "./ui";

const LiqHeatmap = later(() => import("./LiqHeatmap"), "h-[420px]");

type Lean = "up" | "down" | "none";
interface Factor { key: string; label: string; score: number; weight: number; text: string }
interface Level { side: "above" | "below"; price: number; usd: number; dist_pct: number }
interface Day { day: string; lean: Lean; price: number; later: number | null; move: number | null; result: "right" | "wrong" | "flat" | null }
interface Read {
  lean: Lean; strength: "clear" | "slight" | null; score: number; headline: string; why: string; count: number;
  factors: Factor[]; coin: string; price: number | null; move_24h: number | null; move_7d: number | null;
  levels: Level[]; brief: string[]; updated: number;
  record: { right: number; wrong: number; flat: number; no_edge: number; days: Day[] };
}
interface Span { net: number; count: number; wins: number; losses: number }
interface You {
  has_data: boolean; today: Span; week: Span; month: Span; worst: string | null;
  habits: { key: string; label: string; count: number; net: number }[];
}
interface Research { items: { title: string; url: string; label: string; published: string }[] }

const usd0 = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const usdShort = (v: number) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(0)}M` : `$${(v / 1e3).toFixed(0)}K`);
function money(n: number, sign = false): string {
  if (isHidden()) return MASK;
  const a = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : sign && n > 0 ? "+" : ""}$${a}`;
}
const toneOf = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : undefined);
const LEAN_TEXT: Record<Lean, string> = { up: "text-up", down: "text-down", none: "text-txt" };

export default function Futures() {
  const read = useRead(); // the direction card and the brief share one payload
  return (
    // Phone: direction, calculator, then the rest behind a switcher. Desktop: the calculator sits on the right.
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
      <div id="sec-direction" className="lg:col-span-7 lg:col-start-1 lg:row-start-1 min-w-0 scroll-mt-28"><CardBoundary name="direction card"><Direction r={read} /></CardBoundary></div>
      <div id="sec-sizer" className="lg:col-span-5 lg:col-start-8 lg:row-start-1 lg:row-span-2 min-w-0 scroll-mt-28"><CardBoundary name="size calculator"><TradeSizer /></CardBoundary></div>
      <div className="lg:col-span-7 lg:col-start-1 lg:row-start-2 min-w-0">
        <Panes label="More for futures" items={[
          { id: "fut-you", label: "My results", node: <CardBoundary name="trading summary"><YourTrading /></CardBoundary> },
          { id: "fut-brief", label: "Daily brief", node: <CardBoundary name="brief"><Brief d={read.d} /></CardBoundary> },
          { id: "fut-liq", label: "Heatmap", node: <CardBoundary name="heatmap"><LiqHeatmap /></CardBoundary> },
        ]} />
      </div>
    </div>
  );
}

// ── direction ─────────────────────────────────────────────

function useRead() {
  const [d, setD] = useState<Read | null>(null);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    api.get<Read>("/api/futures/read")
      .then((x) => { setD(x); setErr(false); })
      .catch(() => setErr(true))
      .finally(() => setBusy(false));
  }, []);
  useEffect(load, [load]);
  return { d, err, busy, load };
}

function Direction({ r }: { r: ReturnType<typeof useRead> }) {
  const { d, err, busy, load } = r;
  const [open, setOpen] = useState(false);

  return (
    <section className="panel overflow-hidden" aria-labelledby="dir-title">
      <div className="panel-head">
        <div className="min-w-0">
          <h3 id="dir-title" className="panel-title"><Compass size={14} />Bitcoin, next 24 hours</h3>
        </div>
        <div className="flex items-center gap-1">
          <RefreshButton onClick={() => { haptic(); load(); }} busy={busy} what="the direction read" />
          <InfoTip topic="How the lean works">
            <p>Six free signals each get a vote: the trend, where liquidations are stacked, funding, how crowded longs or shorts are, money flowing in or out, and fear and greed. Bigger signals count more.</p>
            <p className="mt-2">When they don&apos;t add up to much, it says &ldquo;No clear edge&rdquo;. One read is saved each day and checked 24 hours later, so you can see how it really does. Moves under 0.25% don&apos;t count either way.</p>
            <p className="mt-2">It&apos;s a lean, not a prediction. Most coins follow Bitcoin, so it&apos;s a fair guide for alts too.</p>
          </InfoTip>
        </div>
      </div>

      {!d && !err && <div className="p-4 space-y-3"><Skeleton className="h-10 w-56" /><Skeleton className="h-4 w-72" /><Skeleton className="h-40" /></div>}
      {!d && err && <Empty retry={load}>Couldn&apos;t get the market data right now.</Empty>}
      {d && (
        <>
          <div className="px-4 pt-3 pb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0">
              <div className={`flex items-center gap-2 text-[28px] sm:text-[32px] leading-none font-bold font-display ${LEAN_TEXT[d.lean]}`}>
                {d.lean === "up" ? <ArrowUpRight size={26} strokeWidth={2.6} aria-hidden /> : d.lean === "down" ? <ArrowDownRight size={26} strokeWidth={2.6} aria-hidden /> : <Minus size={26} strokeWidth={2.6} aria-hidden />}
                {d.headline}
              </div>
              <p className="mt-2 text-body text-dim text-pretty">{d.why}</p>
            </div>
            {d.price != null && (
              <div className="max-sm:order-first max-sm:w-full flex sm:flex-col items-baseline sm:items-end gap-x-2 tabular-nums shrink-0">
                <div className="text-head font-semibold text-txt">{usd0(d.price)}</div>
                {d.move_24h != null && <div className={`text-note ${d.move_24h >= 0 ? "text-up" : "text-down"}`}>{fmtPct(d.move_24h)} today</div>}
              </div>
            )}
          </div>

          <ul className="px-4 pb-3 flex flex-wrap gap-1.5" aria-label="Signals">
            {d.factors.map((f) => <Chip key={f.key} f={f} />)}
          </ul>

          {d.levels.length > 0 && <Watch levels={d.levels} />}
          <Record r={d.record} />

          <button type="button" aria-expanded={open} onClick={() => { haptic(); setOpen((o) => !o); }}
                  className="w-full min-h-11 flex items-center justify-center gap-1.5 border-t border-edge text-body font-semibold text-up hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
            {open ? "Hide the reasons" : "Why it leans this way"}
            <ChevronDown size={15} aria-hidden className={`motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <>
              <ul className="border-t border-edge divide-y divide-edge">
                {d.factors.map((f) => <FactorRow key={f.key} f={f} />)}
              </ul>
              {d.levels.length > 0 && <Levels levels={d.levels} />}
              <p className="px-4 py-3 border-t border-edge text-note text-faint text-pretty">
                A lean isn&apos;t a reason to trade. If you take one, size it from your stop and stay under your daily loss limit.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** One signal in a word: its name and which way it points. The reasons are behind "Why it leans this way". */
function Chip({ f }: { f: Factor }) {
  const side = f.score > 0.1 ? "up" : f.score < -0.1 ? "down" : "flat";
  const Icon = side === "up" ? ArrowUpRight : side === "down" ? ArrowDownRight : Minus;
  const tone = side === "up" ? "text-up border-up/35 bg-up/10" : side === "down" ? "text-down border-down/35 bg-down/10" : "text-dim border-edge bg-panel2";
  return (
    <li className={`inline-flex items-center gap-1 h-8 pl-2.5 pr-2 rounded-full border text-note font-semibold ${tone}`}>
      {f.label}
      <Icon size={14} strokeWidth={2.4} aria-hidden />
      <span className="sr-only">{side === "up" ? "points up" : side === "down" ? "points down" : "neutral"}</span>
    </li>
  );
}

/** The nearest pile on each side, in one line. */
function Watch({ levels }: { levels: Level[] }) {
  const near = (side: Level["side"]) => levels.filter((l) => l.side === side).sort((a, b) => Math.abs(a.dist_pct) - Math.abs(b.dist_pct))[0];
  const up = near("above"), dn = near("below");
  return (
    <div className="px-4 py-3 border-t border-edge flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
      <span className="text-note text-dim">Watch</span>
      {up && <span className="text-body"><span className="font-semibold text-up">{usd0(up.price)}</span> <span className="text-note text-faint">above, {fmtPct(up.dist_pct)}</span></span>}
      {dn && <span className="text-body"><span className="font-semibold text-down">{usd0(dn.price)}</span> <span className="text-note text-faint">below, {fmtPct(dn.dist_pct)}</span></span>}
    </div>
  );
}

/** A centered bar: left of the middle points down, right points up. The words carry the meaning too. */
function FactorRow({ f }: { f: Factor }) {
  const side = f.score > 0.1 ? "up" : f.score < -0.1 ? "down" : "flat";
  const w = Math.min(1, Math.abs(f.score)) * 50;
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="text-head font-semibold text-txt flex-1 min-w-0 truncate">{f.label}</span>
        <span className={`text-note font-semibold w-16 text-right ${side === "up" ? "text-up" : side === "down" ? "text-down" : "text-dim"}`}>
          {side === "up" ? "Up" : side === "down" ? "Down" : "Neutral"}
        </span>
        <span className="relative w-20 sm:w-28 h-2 rounded-full bg-panel2 shrink-0" aria-hidden>
          <span className="absolute left-1/2 top-[-2px] bottom-[-2px] w-px bg-edge2" />
          {side !== "flat" && (
            <span className={`absolute top-0 bottom-0 ${side === "up" ? "left-1/2 rounded-r-full bg-up" : "right-1/2 rounded-l-full bg-down"}`}
                  style={{ width: `${w}%` }} />
          )}
        </span>
      </div>
      <p className="mt-1 text-note text-dim text-pretty">{f.text}</p>
    </li>
  );
}

function Levels({ levels }: { levels: Level[] }) {
  const up = levels.filter((l) => l.side === "above");
  const dn = levels.filter((l) => l.side === "below");
  const Col = ({ title, rows, tone }: { title: string; rows: Level[]; tone: string }) => (
    <div className="min-w-0 px-4 py-3 bg-panel">
      <div className="text-note text-dim">{title}</div>
      {rows.map((l) => (
        <div key={l.price} className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-2 mt-1 tabular-nums">
          <span className={`text-head font-semibold ${tone}`}>{usd0(l.price)}</span>
          <span className="text-note text-faint">{fmtPct(l.dist_pct)} · {usdShort(l.usd)}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div className="border-t border-edge">
      <div className="px-4 pt-3 flex items-center gap-1">
        <h4 className="text-note font-semibold text-txt">Liquidation levels to watch</h4>
        <InfoTip topic="Liquidation levels">
          <p>Estimated prices where lots of leveraged traders would be forced out, from the heatmap below (high leverage, last 24 hours). Shorts get squeezed above the price, longs get flushed below it.</p>
          <p className="mt-2">They&apos;re estimates. Exchanges don&apos;t publish real liquidation prices.</p>
        </InfoTip>
      </div>
      <div className="grid grid-cols-2 gap-px bg-edge mt-2 border-t border-edge">
        <Col title="Shorts squeezed above" rows={up} tone="text-up" />
        <Col title="Longs flushed below" rows={dn} tone="text-down" />
      </div>
    </div>
  );
}

function Record({ r }: { r: Read["record"] }) {
  const graded = r.right + r.wrong;
  const days = [...r.days].reverse();
  return (
    <div className="px-4 py-3 border-t border-edge">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="text-note font-semibold text-txt">How past reads did</h4>
        <span className="text-note text-dim tabular-nums">
          {graded ? <>Right {r.right} of {graded}</> : "First result tomorrow"}
          {r.no_edge > 0 && <> · {r.no_edge} no-edge {r.no_edge === 1 ? "day" : "days"}</>}
        </span>
      </div>
      {days.length > 0 && (
        <ol className="mt-2 flex flex-wrap gap-1" aria-label="Last reads, oldest first">
          {days.map((x) => {
            const when = new Date(x.day + "T12:00:00Z").toLocaleDateString([], { month: "short", day: "numeric" });
            const lean = x.lean === "none" ? "No edge" : `Lean ${x.lean}`;
            const out = x.result == null ? (x.later == null ? "waiting" : "not graded") : x.result;
            const label = `${when}: ${lean}, ${out}${x.move != null ? ` (${fmtPct(x.move)})` : ""}`;
            const cls = x.result === "right" ? "bg-up/15 text-up border-up/40"
              : x.result === "wrong" ? "bg-down/15 text-down border-down/40"
              : "bg-panel2 text-faint border-edge";
            return (
              <li key={x.day} title={label} aria-label={label}
                  className={`size-5 rounded border flex items-center justify-center ${cls}`}>
                {x.result === "right" ? <Check size={12} strokeWidth={2.8} aria-hidden />
                  : x.result === "wrong" ? <X size={12} strokeWidth={2.8} aria-hidden />
                  : x.lean === "none" ? <Minus size={12} aria-hidden />
                  : <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden />}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// ── your trading ──────────────────────────────────────────

function YourTrading() {
  const [y, setY] = useState<You | null>(null);
  const [err, setErr] = useState(false);
  const load = useCallback(() => { api.get<You>("/api/futures/you").then((x) => { setY(x); setErr(false); }).catch(() => setErr(true)); }, []);
  useEffect(load, [load]);
  const open = () => { haptic(); navigate({ tab: "wealth", anchor: "sec-toobit" }); };

  return (
    <section className="panel overflow-hidden" aria-labelledby="you-title">
      <div className="panel-head">
        <h3 id="you-title" className="panel-title"><UserRound size={14} />Your Toobit trading</h3>
        <InfoTip topic="Your Toobit trading">
          <p>Closed positions from your Toobit history, after fees and funding. Days are in Phoenix time.</p>
          <p className="mt-2">&ldquo;What cost you most&rdquo; looks at the last 90 days. Trades opened within 15 minutes of a loss, positions over $2,500 and liquidations were where most of your losses came from before.</p>
        </InfoTip>
      </div>
      {!y && !err && <div className="p-4"><Skeleton className="h-24" /></div>}
      {!y && err && <Empty retry={load}>Couldn&apos;t load your trades.</Empty>}
      {y && !y.has_data && <Empty action={{ label: "Set up Toobit", onClick: open }}>No Toobit trades in the last 90 days.</Empty>}
      {y && y.has_data && (
        <>
          <StatRow className="grid-cols-3 max-sm:[&>:first-child]:!col-span-1 !border-b-0 max-sm:[&>*]:!px-3">
            <StatTile label="Today" value={money(y.today.net, true)} tone={toneOf(y.today.net)}
                      note={`${y.today.count} ${y.today.count === 1 ? "trade" : "trades"}`} />
            <StatTile label="7 days" value={money(y.week.net, true)} tone={toneOf(y.week.net)} note={`${y.week.count} trades`} />
            <StatTile label="30 days" value={money(y.month.net, true)} tone={toneOf(y.month.net)} note={`${y.month.count} trades`} />
          </StatRow>
          <div className="border-t border-edge">
            <h4 className="px-4 pt-3 text-note font-semibold text-txt">What cost you most, last 90 days</h4>
            <ul className="mt-1">
              {[...y.habits].sort((a, b) => a.net - b.net).map((h) => (
                <li key={h.key} className="px-4 py-2 flex items-baseline gap-3">
                  <span className={`flex-1 min-w-0 text-body text-pretty ${h.key === y.worst ? "text-txt font-semibold" : "text-dim"}`}>
                    {h.label}{h.key !== "fees" && <span className="text-faint font-normal tabular-nums"> · {h.count}</span>}
                  </span>
                  <span className={`text-body font-semibold tabular-nums ${h.net < 0 ? "text-down" : h.net > 0 ? "text-up" : "text-dim"}`}>{money(h.net, true)}</span>
                </li>
              ))}
            </ul>
          </div>
          <button type="button" onClick={open}
                  className="w-full min-h-11 flex items-center justify-center gap-1.5 border-t border-edge text-body font-semibold text-up hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
            All Toobit trades <ArrowRight size={15} aria-hidden />
          </button>
        </>
      )}
    </section>
  );
}

// ── brief ─────────────────────────────────────────────────

function Brief({ d }: { d: Read | null }) {
  const [res, setRes] = useState<Research | null>(null);
  useEffect(() => {
    api.get<Research>("/api/futures/research").then(setRes).catch(() => setRes({ items: [] }));
  }, []);

  return (
    <section className="panel overflow-hidden" aria-labelledby="brief-title">
      <div className="panel-head">
        <h3 id="brief-title" className="panel-title"><Newspaper size={14} />Today&apos;s crypto brief</h3>
        {d && <span className="text-caption text-faint tabular-nums">{new Date(d.updated * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
      </div>
      {!d ? <div className="p-4 space-y-2"><Skeleton className="h-4" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-2/3" /></div> : (
        <ul className="px-4 py-3 space-y-2">
          {d.brief.map((s) => (
            <li key={s} className="flex gap-2 text-body text-txt text-pretty"><span className="text-faint" aria-hidden>•</span><span>{s}</span></li>
          ))}
        </ul>
      )}
      <div className="border-t border-edge">
        <h4 className="px-4 pt-3 text-note font-semibold text-txt">Daily reads from analysts</h4>
        {!res ? <div className="p-4"><Skeleton className="h-12" /></div>
          : res.items.length === 0 ? <p className="px-4 py-3 text-note text-dim">No new briefs in the last few days.</p>
          : (
            <ul className="mt-1 pb-1">
              {res.items.map((it) => (
                <li key={it.url}>
                  <a href={it.url} target="_blank" rel="noopener noreferrer"
                     className="flex items-start gap-2 px-4 py-2.5 min-h-11 hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                    <span className="flex-1 min-w-0">
                      <span className="block text-body text-txt text-pretty">{it.title}</span>
                      <span className="block text-caption text-faint mt-0.5">{it.label}{it.published && ` · ${timeAgo(new Date(it.published).toISOString())}`}</span>
                    </span>
                    <ExternalLink size={14} className="shrink-0 mt-1 text-faint" aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
          )}
      </div>
    </section>
  );
}
