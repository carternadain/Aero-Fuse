"use client";

import InfoTip from "./InfoTip";
import { useEffect, useState } from "react";
import { Hourglass, Plus, Target, Trash2 } from "lucide-react";
import { api, fmtPrice, fmtPct } from "@/lib/api";
import { haptic, navigate, openTicker } from "@/lib/bus";
import { fmtQty } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
import { PayoffChart, PayoffTable, breakevenOf, type Payoff } from "./PayoffChart";
import Skeleton from "./Skeleton";
import { Disclosure, Empty, RefreshButton, Sheet, SheetActions } from "./ui";

interface Sig { name: string; value: string; heat: number | null; note: string }
interface Heat {
  short: number | null; mid: number | null; long: number | null; overall: number | null;
  labels?: { short: string; mid: string; long: string; overall: string };
  daily_vol_pct?: number; signals: { short: Sig[]; mid: Sig[]; long: Sig[] };
}
interface Opt {
  underlying: string; underlying_price: number | null; strike: number; right: "call" | "put"; expiry: string; dte: number;
  moneyness_pct?: number; itm?: boolean; intrinsic?: number; time_value?: number; time_value_share?: number | null;
  fade_30d?: number; breakeven?: number; to_breakeven_pct?: number; per_day_now?: number;
}
interface Rule { tp: { pct: number; trim: number }[]; stop?: number; trail?: number; heat?: number }
interface Row {
  key: string; kind: "crypto" | "stock" | "option"; symbol: string; display: string; qty: number; value: number;
  price: number | null; change_1d: number | null; accounts: string[];
  gain_pct: number | null; gain_usd: number | null; weight_pct: number; heat: Heat; option: Opt | null;
  from_high_pct: number | null; rule: Rule | null; hits: { id: string; tone: "up" | "down" | "amber"; text: string }[];
}
interface Desk { rows: Row[] }

function heatColor(h: number | null): string {
  if (h == null) return "var(--color-faint)";
  if (h < 30) return "var(--color-cyan)";
  if (h < 45) return "var(--color-up)";
  if (h < 58) return "var(--color-dim)";
  if (h < 70) return "var(--color-amber)";
  if (h < 82) return "var(--color-warn)";
  return "var(--color-down)";
}

const LEVELS = 5;
/** How stretched the stock is: five steps, the current one filled. A reading, so nothing on it looks draggable. */
function Stretch({ h, label, word }: { h: number | null; label: string; word?: string }) {
  const at = h == null ? -1 : Math.min(LEVELS - 1, Math.floor((h / 100) * LEVELS));
  return (
    <div className="min-w-0">
      <div className="text-note text-dim">{label}</div>
      <div className="text-body font-semibold text-txt truncate">{word ?? "No data"}</div>
      <div className="mt-1.5 flex gap-0.5" aria-hidden>
        {Array.from({ length: LEVELS }, (_, i) => <span key={i} className="h-1.5 flex-1 rounded-[2px]" style={{ background: i === at ? heatColor(h) : "var(--color-edge2)" }} />)}
      </div>
    </div>
  );
}

const PRESETS: [string, Rule][] = [
  ["Sell in thirds", { tp: [{ pct: 50, trim: 25 }, { pct: 100, trim: 25 }, { pct: 200, trim: 25 }], stop: -35 }],
  ["Quick swing", { tp: [{ pct: 20, trim: 33 }, { pct: 40, trim: 33 }], stop: -15, trail: 12 }],
  ["Half at double", { tp: [{ pct: 100, trim: 50 }], stop: -50, heat: 80 }],
];

function RuleEditor({ row, onClose, onSaved }: { row: Row; onClose: () => void; onSaved: () => void }) {
  const [r, setR] = useState<Rule>(row.rule ?? { tp: [] });
  const save = async (rule: Rule | null) => {
    await api.put("/api/exits/rule", { key: row.key, rule });
    haptic();
    onSaved();
  };
  const num = (v: string) => (v === "" ? undefined : Number(v));
  return (
    <Sheet title={`Sell plan for ${row.display}`} onClose={onClose}>
    <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(r); }}>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Ready-made plans">
        {PRESETS.map(([n, p]) => (
          <button key={n} type="button" onClick={() => setR(p)} className="chip">{n}</button>
        ))}
      </div>
      <div className="space-y-2">
        {r.tp.length > 0 && (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] gap-2 field-label" aria-hidden><span>When it&apos;s up (%)</span><span>Sell (%)</span><span /></div>
        )}
        {r.tp.map((t, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] gap-2 items-center">
            <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={t.pct} aria-label={`Level ${i + 1}: gain in percent`}
                   onChange={(e) => setR({ ...r, tp: r.tp.map((x, j) => (j === i ? { ...x, pct: Number(e.target.value) } : x)) })} />
            <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={t.trim} aria-label={`Level ${i + 1}: percent to sell`}
                   onChange={(e) => setR({ ...r, tp: r.tp.map((x, j) => (j === i ? { ...x, trim: Number(e.target.value) } : x)) })} />
            <button type="button" className="icon-btn !m-0 h-10 w-10 rounded-lg focus-visible:outline-2 focus-visible:outline-cyan" aria-label={`Remove level ${i + 1}`} onClick={() => setR({ ...r, tp: r.tp.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button type="button" className="btn" onClick={() => setR({ ...r, tp: [...r.tp, { pct: (r.tp.at(-1)?.pct ?? 0) + 50, trim: 25 }] })}><Plus size={14} aria-hidden />Add level</button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="field-wrap"><span className="field-label">Stop loss (% down)</span>
          <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={r.stop != null ? Math.abs(r.stop) : ""} onChange={(e) => setR({ ...r, stop: num(e.target.value) })} /></label>
        <label className="field-wrap"><span className="field-label">Trailing stop (%)</span>
          <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={r.trail ?? ""} onChange={(e) => setR({ ...r, trail: num(e.target.value) })} /></label>
        <label className="field-wrap col-span-2"><span className="field-label">Tell me when the stock is this stretched (0 to 100)</span>
          <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="done" value={r.heat ?? ""} onChange={(e) => setR({ ...r, heat: num(e.target.value) })} /></label>
      </div>
      <p className="text-note text-dim leading-snug">Checked every 10 minutes. You get one notification each time a level is reached.</p>
      <SheetActions submit="Save plan" del={row.rule ? { label: "Remove plan", run: () => save(null) } : undefined} />
    </form>
    </Sheet>
  );
}

const left = (dte: number) => (dte <= 0 ? "Expires today" : dte < 60 ? `${dte} days left` : dte < 730 ? `${Math.round(dte / 30.4)} months left` : `${(dte / 365).toFixed(1)} years left`);

function RowCard({ row, only, onSaved }: { row: Row; only: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(only);
  const [why, setWhy] = useState(false);
  const [edit, setEdit] = useState(false);
  const h = row.heat;
  const o = row.option;
  const target = row.kind === "option" && o ? { symbol: o.underlying, kind: "stock" as const } : { symbol: row.symbol, kind: row.kind as "crypto" | "stock" };
  // What was paid per share; without it, today's price stands in and the chart says so
  const paid = row.gain_usd != null ? (row.value - row.gain_usd) / (row.qty * 100) : row.price;
  const pay: Payoff | null = o?.underlying_price && paid ? { symbol: o.underlying, strike: o.strike, right: o.right, paid, contracts: row.qty, spot: o.underlying_price } : null;
  const last = o ? new Date(o.expiry + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
  const be = pay ? breakevenOf(pay) : null;
  const need = pay && be != null ? (be / pay.spot - 1) * 100 : null;
  const there = need != null && o && (o.right === "call" ? need <= 0 : need >= 0);
  const timeShare = o?.time_value_share ?? null;

  const head = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-title font-bold text-txt truncate">{o ? `${o.underlying} $${fmtPrice(o.strike).replace(/\.00$/, "")} ${o.right}` : row.display}</span>
        <span className="block text-note text-dim tabular-nums">
          {o && <><span className={o.dte < 60 ? "text-down font-semibold" : ""}>{left(o.dte)}</span> · </>}{fmtQty(row.qty)} contract{row.qty === 1 ? "" : "s"}
        </span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="block text-title font-bold text-txt">{fmtUsd(row.value)}</span>
        {row.gain_pct != null && <span className={`block text-note font-semibold ${row.gain_pct >= 0 ? "text-up" : "text-down"}`}>{fmtPct(row.gain_pct)}</span>}
      </span>
    </>
  );
  return (
    <div className="border-t border-edge first:border-t-0">
      {only ? <div className="flex items-center gap-3 px-4 py-3">{head}</div> : (
        <button type="button" aria-expanded={open} onClick={() => { haptic(); setOpen(!open); }}
                className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
          {head}<Disclosure open={open} />
        </button>
      )}
      {row.hits.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-4 pb-3">
          {row.hits.map((x) => (
            <span key={x.id} className={`text-note font-semibold px-2 py-0.5 rounded-md ${x.tone === "up" ? "bg-up/15 text-up" : x.tone === "down" ? "bg-down/15 text-down" : "bg-amber/15 text-amber"}`}>
              <Target size={11} aria-hidden className="inline -mt-0.5 mr-1" />{x.text}
            </span>
          ))}
        </div>
      )}

      {open && (
        <div className={`px-4 pb-4 divide-y divide-edge ${only ? "" : "pt-3"}`}>
          {pay && o && be != null && need != null && (
            <div className="pb-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-6 lg:items-center">
              <div className="min-w-0">
                <h3 className="text-body font-bold text-txt">If you hold it to {last}</h3>
                <p className="text-body text-dim tabular-nums">
                  {there ? <>{o.underlying} is already past your break even of <b className="text-txt">${fmtPrice(be)}</b>.</>
                    : <>{o.underlying} has to {o.right === "call" ? "rise" : "fall"} <b className="text-txt">{Math.abs(need).toFixed(0)}%</b> to ${fmtPrice(be)} for you to break even.</>}
                  {row.gain_usd == null && " This uses today's price, because what you paid isn't saved."}
                </p>
                <div className="mt-2"><PayoffChart o={pay} when={last} hide /></div>
              </div>
              <PayoffTable o={pay} hide />
            </div>
          )}

          {o && timeShare != null && (
            <div className="py-4">
              <h3 className="text-body font-bold text-txt">What today&apos;s price is made of</h3>
              <div className="mt-2 flex h-7 gap-0.5" role="img" aria-label={`${(100 - timeShare).toFixed(0)}% real value, ${timeShare.toFixed(0)}% time`}>
                {timeShare < 99.5 && <span className="rounded-[4px] bg-cyan" style={{ width: `${100 - timeShare}%` }} />}
                {timeShare > 0.5 && <span className="rounded-[4px] bg-amber" style={{ width: `${timeShare}%` }} />}
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-4 tabular-nums">
                <div>
                  <dt className="flex items-center gap-1.5 text-note text-dim"><span className="size-2 rounded-full bg-cyan" aria-hidden />Real value, {(100 - timeShare).toFixed(0)}%</dt>
                  <dd className="text-head font-bold text-txt">{fmtUsd(o.intrinsic ?? 0)}</dd>
                  <dd className="text-note text-dim leading-snug">What it&apos;s worth if used today</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-note text-dim"><span className="size-2 rounded-full bg-amber" aria-hidden />Time, {timeShare.toFixed(0)}%</dt>
                  <dd className="text-head font-bold text-txt">{fmtUsd(o.time_value ?? 0)}</dd>
                  <dd className="text-note text-dim leading-snug">{o.fade_30d != null ? <>Loses about {fmtUsd(o.fade_30d)} over the next 30 days if {o.underlying} sits still</> : "Fades to nothing by the last day"}</dd>
                </div>
              </dl>
            </div>
          )}

          <div className="py-4">
            <h3 className="text-body font-bold text-txt">How stretched {o?.underlying ?? row.display} is</h3>
            <div className="mt-2 grid grid-cols-3 gap-4">
              <Stretch h={h.short} label="Short term" word={h.labels?.short} />
              <Stretch h={h.mid} label="Mid term" word={h.labels?.mid} />
              <Stretch h={h.long} label="Long term" word={h.labels?.long} />
            </div>
            <button type="button" aria-expanded={why} onClick={() => { haptic(); setWhy(!why); }}
                    className="mt-2 w-full min-h-11 flex items-center justify-between text-body font-semibold text-dim hover:text-txt rounded-lg focus-visible:outline-2 focus-visible:outline-cyan">
              What that&apos;s based on <Disclosure open={why} />
            </button>
            {why && (
              <div className="grid gap-x-8 gap-y-3 lg:grid-cols-3">
                {(["short", "mid", "long"] as const).map((hz) => (
                  <div key={hz}>
                    <div className="text-note font-semibold text-dim">{hz === "short" ? "Short term" : hz === "mid" ? "Mid term" : "Long term"}</div>
                    {h.signals[hz].map((s) => (
                      <div key={s.name} className="py-1.5 border-b border-edge last:border-b-0">
                        <div className="flex justify-between gap-2 text-note"><span className="text-txt font-semibold">{s.name}</span>
                          <span className="tabular-nums text-dim">{String(s.value).replace(/-(?=\d)/g, "−")}</span></div>
                        <div className="text-note text-dim leading-snug">{s.note}</div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-4">
            <button type="button" className="btn btn-primary" onClick={() => setEdit(true)}>
              <Target size={14} aria-hidden /> {row.rule ? "Edit sell plan" : "Set a sell plan"}
            </button>
            <button type="button" className="btn" onClick={() => openTicker(target)}>{o?.underlying ?? row.display} chart</button>
          </div>
        </div>
      )}
      {edit && <RuleEditor row={row} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onSaved(); }} />}
    </div>
  );
}

/** Options you hold: what each one pays if you hold it, how much of its price is time, and your sell plan. */
export default function OptionsPlan() {
  const [d, setD] = useState<Desk | null>(null);
  const [loading, setLoading] = useState(false);
  const load = () => { setLoading(true); api.get<Desk>("/api/exits?kind=option").then(setD).catch(() => {}).finally(() => setLoading(false)); };
  useEffect(() => { load(); const t = setInterval(load, 300_000); return () => clearInterval(t); }, []);

  const rows = d?.rows ?? [];
  const noCost = rows.filter((r) => r.gain_pct == null).length;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Hourglass size={14} />Options you hold</span>
        <div className="flex items-center gap-2">
          <InfoTip topic="options you hold" title="Reading your options">
            <p>The chart shows what you make or lose if you hold the option to its last day. The line crosses from loss to profit at your break even.</p>
            <p>Part of an option&apos;s price is time. It shrinks every day the stock sits still, slowly at first and fastest in the last 60 days or so. That estimate uses a square-root-of-time rule, not a full options model.</p>
            <p>&quot;How stretched&quot; runs from washed out to overheated for the stock itself. It says how far price has run, not where it goes next.</p>
          </InfoTip>
          <RefreshButton what="options" busy={loading} onClick={load} />
        </div>
      </div>


      {!d ? (
        <div className="p-3 space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <>
          {rows.map((r) => <RowCard key={r.key} row={r} only={rows.length === 1} onSaved={load} />)}
          {!rows.length && <Empty action={{ label: "Add an option", onClick: () => navigate({ tab: "wealth", anchor: "sec-wealth" }) }}>You don&apos;t hold any options right now.</Empty>}
          <div className="px-4 py-3 border-t border-edge text-note text-dim leading-relaxed space-y-1">
            {noCost > 0 && <p>Aero doesn&apos;t know what you paid for {noCost === 1 ? "one of these" : `${noCost} of these`}, so it can&apos;t show the gain or check a sell plan.{" "}
              <button className="text-up font-semibold min-h-10" onClick={() => navigate({ tab: "wealth", anchor: "sec-wealth" })}>Add it in Wealth</button></p>}
            <p>Not financial advice.</p>
          </div>
        </>
      )}
    </section>
  );
}
