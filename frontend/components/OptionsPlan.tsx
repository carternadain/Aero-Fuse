"use client";

import InfoTip from "./InfoTip";
import { useEffect, useState } from "react";
import { Hourglass, Plus, Target, Trash2 } from "lucide-react";
import { api, fmtPrice, fmtPct } from "@/lib/api";
import { haptic, navigate, openTicker } from "@/lib/bus";
import { fmtCents, isHidden } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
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

function Bar({ h, label }: { h: number | null; label: string }) {
  return (
    <div className="min-w-0">
      <div className="flex justify-between text-note"><span className="text-dim">{label}</span>
        <span className="font-bold tabular-nums" style={{ color: heatColor(h) }}>{h != null ? h.toFixed(0) : "—"}</span></div>
      <div className="h-1.5 rounded-full bg-edge mt-1 relative overflow-hidden"
           style={{ background: "linear-gradient(90deg, var(--color-cyan), var(--color-up) 35%, var(--color-dim) 52%, var(--color-amber) 66%, var(--color-down))", opacity: 0.35 }} />
      {h != null && (
        <div className="relative h-0">
          <span className="absolute -top-[9px] w-2.5 h-2.5 rounded-full border-2 border-bg" style={{ left: `calc(${h}% - 5px)`, background: heatColor(h) }} />
        </div>
      )}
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
        <label className="field-wrap col-span-2"><span className="field-label">Tell me when heat reaches (0 to 100)</span>
          <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="done" value={r.heat ?? ""} onChange={(e) => setR({ ...r, heat: num(e.target.value) })} /></label>
      </div>
      <p className="text-note text-dim leading-snug">Checked every 10 minutes. You get one notification each time a level is reached.</p>
      <SheetActions submit="Save plan" del={row.rule ? { label: "Remove plan", run: () => save(null) } : undefined} />
    </form>
    </Sheet>
  );
}

function RowCard({ row, only, onSaved }: { row: Row; only: boolean; onSaved: () => void }) {
  // One option on a big screen: there is room, so show everything
  const [open, setOpen] = useState(() => only && window.matchMedia("(min-width: 1024px)").matches);
  const [edit, setEdit] = useState(false);
  const h = row.heat;
  const o = row.option;
  const target = row.kind === "option" && o ? { symbol: o.underlying, kind: "stock" as const } : { symbol: row.symbol, kind: row.kind as "crypto" | "stock" };
  return (
    <div className="border-t border-edge/60 first:border-t-0">
      <button aria-expanded={open} className="w-full text-left px-4 py-3 min-h-10 hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan" onClick={() => setOpen(!open)}>
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl flex flex-col items-center justify-center shrink-0 border"
               style={{ borderColor: heatColor(h.overall), background: `color-mix(in srgb, ${heatColor(h.overall)} 12%, transparent)` }}>
            <span className="text-head font-extrabold tabular-nums leading-none text-txt">{h.overall?.toFixed(0) ?? "—"}</span>
            <span className="text-caption font-semibold text-dim mt-0.5">heat</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-head font-bold text-txt truncate">{row.display}</span>
              <span className="text-caption font-bold" style={{ color: heatColor(h.overall) }}>{h.labels?.overall}</span>
            </div>
            <div className="text-note text-dim tabular-nums">
              {fmtCents(row.value)}
              {row.gain_pct != null && <> · <span className={row.gain_pct >= 0 ? "text-up" : "text-down"}>{fmtPct(row.gain_pct)}</span></>}
              {" · "}{row.weight_pct}% of holdings
              {row.from_high_pct != null && <> · {Math.abs(row.from_high_pct).toFixed(0)}% below its 3-month high</>}
            </div>
          </div>
          <Disclosure open={open} />
        </div>
        <div className="grid grid-cols-3 gap-3 mt-3">
          <Bar h={h.short} label="Short" />
          <Bar h={h.mid} label="Mid" />
          <Bar h={h.long} label="Long" />
        </div>
        {row.hits.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {row.hits.map((x) => (
              <span key={x.id} className={`text-caption font-bold px-2 py-0.5 rounded-md ${x.tone === "up" ? "bg-up/15 text-up" : x.tone === "down" ? "bg-down/15 text-down" : "bg-amber/15 text-amber"}`}>
                <Target size={10} className="inline -mt-0.5 mr-1" />{x.text}
              </span>
            ))}
          </div>
        )}
      </button>

      {open && (
        <div className="px-4 pb-4">
          {o && (
            <div className="rounded-xl border border-edge bg-panel2/30 p-3 mb-3">
              <div className="text-note font-semibold text-dim mb-2">What time is costing you</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-note">
                <Cell k="Expires" v={`${new Date(o.expiry + "T12:00:00").toLocaleDateString([], { month: "short", year: "numeric" })} · ${o.dte}d`}
                      tone={o.dte < 60 ? "text-down" : o.dte < 150 ? "text-amber" : undefined} />
                <Cell k={`From $${o.strike} strike`} v={o.moneyness_pct != null ? `${fmtPct(o.moneyness_pct)} ${o.itm ? "ITM" : "OTM"}` : "—"} />
                <Cell k="Breakeven at expiry" v={o.breakeven != null ? `$${fmtPrice(o.breakeven)} (${fmtPct(o.to_breakeven_pct ?? 0)})` : "—"} />
                <Cell k="Time value" v={o.time_value_share != null ? `${isHidden() ? "•••" : fmtUsd(o.time_value ?? 0)} (${o.time_value_share.toFixed(0)}%)` : "—"} />
                <Cell k="Fades in 30 days" v={o.fade_30d != null ? (isHidden() ? "•••" : `≈ ${fmtCents(o.fade_30d)}`) : "—"} tone="text-amber" />
                <Cell k="Fades each day" v={o.per_day_now != null ? (isHidden() ? "•••" : `≈ ${fmtCents(o.per_day_now)}`) : "—"} />
              </div>
              <p className="text-note text-dim mt-2 leading-relaxed">
                If {o.underlying} doesn&apos;t move, the time-value part of the price shrinks, slowly now and faster in the last ~60 days.
                Estimates use the square-root-of-time rule, not a full options model.
              </p>
            </div>
          )}
          <div className="grid gap-x-8 gap-y-3 lg:grid-cols-3">
          {(["short", "mid", "long"] as const).map((hz) => (
            <div key={hz}>
              <div className="text-note font-semibold text-dim">
                {hz === "short" ? "Short term" : hz === "mid" ? "Mid term" : "Long term"} · <span style={{ color: heatColor(h[hz]) }}>{h.labels?.[hz]}</span>
              </div>
              {h.signals[hz].map((s) => (
                <div key={s.name} className="flex items-start gap-2 py-1.5 border-b border-edge/40 last:border-b-0">
                  <span className="mt-1 w-2 h-2 rounded-full shrink-0" style={{ background: heatColor(s.heat) }} />
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2 text-note"><span className="text-txt font-semibold">{s.name}</span>
                      <span className="tabular-nums text-dim">{String(s.value).replace(/-(?=\d)/g, "−")}</span></div>
                    <div className="text-note text-dim leading-snug">{s.note}</div>
                  </div>
                </div>
              ))}
            </div>
          ))}
          </div>
          <div className="flex flex-wrap gap-2 mt-4">
            <button className="btn" onClick={() => openTicker(target)}>Full chart</button>
            <button className="btn btn-primary" onClick={() => setEdit(true)}>
              <Target size={12} /> {row.rule ? "Edit sell plan" : "Set sell plan"}
            </button>
          </div>
          {edit && <RuleEditor row={row} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onSaved(); }} />}
        </div>
      )}
    </div>
  );
}

function Cell({ k, v, tone }: { k: string; v: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg bg-panel/60 px-2.5 py-1.5 min-w-0">
      <div className="text-note text-dim truncate">{k}</div>
      <div className={`font-bold tabular-nums truncate ${tone ?? "text-txt"}`}>{v}</div>
    </div>
  );
}

/** Options you hold: heat for the underlying, the option clock, and your sell plan per contract. */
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
            <p>Heat is 0-100 for the stock behind the option: under 30 = washed out, 45-58 = neutral, over 70 = stretched, over 82 = overheated. It describes how stretched price is, not where it goes next.</p>
            <p>The option clock shows what time is costing you: days to expiry, breakeven, and how much of the price is time value that fades if the stock doesn&apos;t move.</p>
            <p>Sell plans are checked every 10 minutes. When a level hits you get a push notification (if on), once per hit.</p>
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
            {noCost > 0 && <p>{noCost} {noCost === 1 ? "option has" : "options have"} no cost basis, so gains and % rules can&apos;t be checked.{" "}
              <button className="text-up font-semibold min-h-10" onClick={() => navigate({ tab: "wealth", anchor: "sec-wealth" })}>Add cost basis in Wealth</button></p>}
            <p>Not financial advice. The decision is yours; this is the data and your own plan side by side.</p>
          </div>
        </>
      )}
    </section>
  );
}
