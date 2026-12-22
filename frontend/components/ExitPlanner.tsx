"use client";

// Sell plan: pick a holding, pick one of three plans, turn it on. The steps show the price, how much to
// sell and what it pays; Aero sends a notification at each one. Your own steps are one tap away in a sheet.

import { useEffect, useMemo, useState } from "react";
import { Check, Pencil, Plus, Target, Trash2 } from "lucide-react";
import type { ZoneHolding, ZonesResponse } from "@/lib/types";
import { api, fmtPct, fmtPrice } from "@/lib/api";
import { haptic, navigate, toast } from "@/lib/bus";
import { fmtQty, isHidden } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
import InfoTip from "./InfoTip";
import Select from "./Select";
import Skeleton from "./Skeleton";
import { Empty, FieldError, RefreshButton, Seg, Sheet, SheetActions } from "./ui";

interface Rule { tp: { pct: number; trim: number }[]; stop?: number; trail?: number; heat?: number }
interface Step { price: number; pct: number }
interface Plan { steps: Step[]; stop: number; trail: number } // 0 = off

const SEL_KEY = "exitplan:sel";
const MAX_STEPS = 6; // the saved rule stores at most six
const keyOf = (h: Pick<ZoneHolding, "kind" | "symbol">) => `${h.kind}:${h.symbol}`;
const NONE: Plan = { steps: [], stop: 0, trail: 0 };

/** A tidy price for a target: $284, $12.35, $0.1712 */
const tidy = (n: number) => (n >= 100 ? Math.round(n) : n >= 1 ? Number(n.toFixed(2)) : Number(n.toPrecision(4)));
const num = (s: string) => { const n = Number(s.replace(/[$,%\s]/g, "")); return s.trim() && isFinite(n) ? n : null; };
const pctText = (n: number) => `${Number(n.toFixed(1))}%`;
const priceText = (n: number) => `$${fmtPrice(n)}`;
const same = (a: Plan, b: Plan) => a.stop === b.stop && a.trail === b.trail && sameSteps(a.steps, b.steps);
const sameSteps = (a: Step[], b: Step[]) => a.length === b.length && a.every((s, i) => Math.abs(s.price / b[i].price - 1) < 0.002 && Math.abs(s.pct - b[i].pct) < 0.05);

function fromRule(r: Rule | undefined, cost: number): Plan {
  if (!r) return NONE;
  return {
    steps: [...(r.tp ?? [])].sort((a, b) => a.pct - b.pct).map((t) => ({ price: tidy(cost * (1 + t.pct / 100)), pct: t.trim })),
    stop: Math.abs(r.stop ?? 0), trail: r.trail ?? 0,
  };
}

interface Ready { name: string; sub: string; steps: Step[] }
/** Built from the higher of what you paid and today's price, so no step has already passed. */
function readyMade(cost: number, now: number): Ready[] {
  const base = Math.max(cost, now), of = base === now && now > cost ? "today's price" : "what you paid";
  const back = Math.max(cost * 2, now * 1.1), backPct = Math.min(100, Math.ceil((cost / back) * 100));
  return [
    { name: "Sell on the way up", sub: `A quarter each at 1.5×, 2× and 3× ${of}. You keep the last quarter.`, steps: [1.5, 2, 3].map((m) => ({ price: tidy(base * m), pct: 25 })) },
    { name: "Get your money back", sub: `Sell ${backPct}% at ${priceText(tidy(back))}. That covers what you paid, and the rest rides.`, steps: [{ price: tidy(back), pct: backPct }] },
    { name: "Sell it all at one price", sub: `Everything at ${priceText(tidy(base * 1.5))}, 1.5× ${of}.`, steps: [{ price: tidy(base * 1.5), pct: 100 }] },
  ];
}

function StepsSheet({ h, cost, plan, onClose, onDone }: { h: ZoneHolding; cost: number; plan: Plan; onClose: () => void; onDone: (p: Plan) => void }) {
  const [rows, setRows] = useState(() => (plan.steps.length ? plan.steps : [{ price: tidy(Math.max(cost, h.price ?? 0) * 1.5), pct: 25 }]).map((s) => ({ price: String(s.price), pct: String(s.pct) })));
  const [trail, setTrail] = useState(plan.trail ? String(plan.trail) : "");
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, patch: Partial<{ price: string; pct: string }>) => { setErr(null); setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))); };
  const total = rows.reduce((t, r) => t + (num(r.pct) ?? 0), 0);

  const done = () => {
    const steps = rows.filter((r) => r.price.trim() || r.pct.trim()).map((r) => ({ price: num(r.price) ?? 0, pct: num(r.pct) ?? 0 }));
    const t = trail.trim() ? num(trail) : 0;
    if (steps.some((s) => s.price <= 0 || s.pct <= 0)) return setErr("Each step needs a price and how much to sell.");
    if (steps.some((s) => s.price <= cost)) return setErr(`Prices have to be above ${priceText(cost)}, what you paid.`);
    if (total > 100.05) return setErr(`Your steps add up to ${pctText(total)}. Keep them to 100% or less.`);
    if (t == null || t < 0 || t >= 100) return setErr("The drop from its high has to be between 1 and 99%.");
    onDone({ ...plan, steps: steps.sort((a, b) => a.price - b.price), trail: t });
  };

  const cols = "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] gap-2 items-center";
  return (
    <Sheet title="Your own steps" sub={`${h.symbol}, you paid ${isHidden() ? "$•••••" : priceText(cost)}`} onClose={onClose}>
      <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); done(); }}>
        <div className="space-y-2">
          <div className={`${cols} field-label`} aria-hidden><span>When it hits ($)</span><span>Sell (%)</span><span /></div>
          {rows.map((r, i) => (
            <div key={i} className={cols}>
              <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={r.price} aria-label={`Step ${i + 1}: price in dollars`} onChange={(e) => set(i, { price: e.target.value })} />
              <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={r.pct} aria-label={`Step ${i + 1}: percent to sell`} onChange={(e) => set(i, { pct: e.target.value })} />
              <button type="button" className="icon-btn !m-0 size-10 rounded-lg focus-visible:outline-2 focus-visible:outline-cyan" aria-label={`Remove step ${i + 1}`} onClick={() => { setErr(null); setRows(rows.filter((_, j) => j !== i)); }}><Trash2 size={15} aria-hidden /></button>
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <button type="button" className="btn" disabled={rows.length >= MAX_STEPS}
                    onClick={() => { const top = Math.max(cost, h.price ?? 0, ...rows.map((r) => num(r.price) ?? 0)); setRows([...rows, { price: String(tidy(top * 1.25)), pct: String(Math.min(25, Math.max(0, 100 - total)) || 25) }]); }}>
              <Plus size={14} aria-hidden />Add a step
            </button>
            <span className={`text-note tabular-nums ${total > 100.05 ? "text-down font-semibold" : "text-dim"}`}>Sells {pctText(total)} in all</span>
          </div>
        </div>
        <label className="field-wrap">
          <span className="field-label">Also warn me if it drops this much from its high (%)</span>
          <input className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="done" placeholder="Optional" value={trail} onChange={(e) => { setErr(null); setTrail(e.target.value); }} />
        </label>
        <SheetActions error={err} submit="Use these steps" />
      </form>
    </Sheet>
  );
}

export default function ExitPlanner() {
  const [holdings, setHoldings] = useState<ZoneHolding[] | null>(null);
  const [rules, setRules] = useState<Record<string, Rule> | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<string>(() => { try { const s = JSON.parse(localStorage.getItem(SEL_KEY) || "null"); return s ? keyOf(s) : ""; } catch { return ""; } });
  const [draft, setDraft] = useState<Plan | null>(null); // null = showing what's saved
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setFailed(false);
    Promise.all([api.get<ZonesResponse>("/api/zones"), api.get<{ rules: Record<string, Rule> }>("/api/exits/rules")])
      .then(([z, r]) => { setHoldings(z.holdings); setRules(r.rules ?? {}); })
      .catch(() => setFailed(true)).finally(() => setLoading(false));
  };
  useEffect(load, []);

  const on = (k: string) => { const r = rules?.[k]; return !!r && (!!r.tp?.length || r.stop != null || r.trail != null); };
  const h = holdings?.find((x) => keyOf(x) === sel) ?? holdings?.[0] ?? null;
  const key = h ? keyOf(h) : "";
  const cost = h?.cost_basis && h.cost_basis > 0 ? h.cost_basis : null;
  const now = h?.price && h.price > 0 ? h.price : null;
  const saved = useMemo(() => (cost ? fromRule(rules?.[key], cost) : NONE), [rules, key, cost]);
  const plan = draft ?? saved;
  const ready = cost ? readyMade(cost, now ?? cost) : [];
  const choice = ready.findIndex((r) => sameSteps(r.steps, plan.steps));
  const custom = plan.steps.length > 0 && choice < 0;
  const active = on(key);
  const changed = !!draft && !same(draft, saved);

  const change = (p: Plan) => { haptic(); setErr(null); setDraft(p); };
  const choose = (k: string) => {
    setSel(k); setDraft(null); setErr(null);
    const x = holdings?.find((v) => keyOf(v) === k);
    try { if (x) localStorage.setItem(SEL_KEY, JSON.stringify({ kind: x.kind, symbol: x.symbol })); } catch { /* unavailable */ }
  };
  const put = async (rule: Rule | null, msg: string) => {
    setSaving(true); setErr(null);
    try {
      const r = await api.put<{ rules?: Record<string, Rule> }>("/api/exits/rule", { key, rule });
      setRules(r.rules ?? (() => { const n = { ...rules }; if (rule) n[key] = rule; else delete n[key]; return n; })());
      setDraft(null); haptic(); toast(msg);
    } catch { setErr("Couldn't save the plan. Try again."); } finally { setSaving(false); }
  };
  const save = () => {
    if (!cost || !h) return;
    if (!plan.steps.length && !plan.stop && !plan.trail) { put(null, `${h.symbol} plan is off`); return; }
    const heat = rules?.[key]?.heat;
    put({
      tp: plan.steps.map((s) => ({ pct: Number(((s.price / cost - 1) * 100).toFixed(2)), trim: s.pct })),
      ...(plan.stop ? { stop: -plan.stop } : {}), ...(plan.trail ? { trail: plan.trail } : {}), ...(heat != null ? { heat } : {}),
    }, `${h.symbol} plan is on`);
  };

  const out = h ? plan.steps.reduce((t, s) => t + (h.qty * s.pct * s.price) / 100, 0) : 0;
  const kept = Math.max(0, 100 - plan.steps.reduce((t, s) => t + s.pct, 0));
  const stops = [...new Set([0, 10, 20, 30, plan.stop])].sort((a, b) => a - b);
  const card = (sel: boolean) => `w-full min-h-[64px] flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan ${sel ? "border-up/60 bg-up/10" : "border-edge2 hover:bg-panel2/60"}`;
  const Dot = ({ on }: { on: boolean }) => (
    <span aria-hidden className={`size-5 shrink-0 rounded-full border flex items-center justify-center ${on ? "border-up bg-up text-on-up" : "border-faint"}`}>{on && <Check size={13} strokeWidth={3} />}</span>
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Target size={14} /> Sell plan</span>
        <div className="flex items-center gap-2">
          <InfoTip topic="the sell plan">
            <p>Decide now what price you would sell at, so you don&apos;t have to decide in the moment.</p>
            <p>Aero never sells anything. It checks prices every 10 minutes and sends you one notification at each step.</p>
            <p>Not financial advice. Taxes aren&apos;t included.</p>
          </InfoTip>
          <RefreshButton what="holdings" busy={loading} onClick={load} />
        </div>
      </div>

      {failed && !holdings ? <Empty retry={load}>Couldn&apos;t load your holdings.</Empty>
        : !holdings || !rules ? <div className="p-4 space-y-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-48 w-full" /></div>
        : !h ? <Empty action={{ label: "Add holdings", onClick: () => navigate({ tab: "wealth", anchor: "sec-wealth" }) }}>Add what you hold to plan when to sell it.</Empty>
        : (
        <div className="p-4 space-y-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <div className="w-full sm:w-56">
              <Select aria-label="Holding" className="field !min-h-12 !text-head font-bold" value={key} onChange={choose}>
                {holdings.map((x) => <option key={keyOf(x)} value={keyOf(x)}>{x.symbol}{on(keyOf(x)) ? " (plan on)" : ""}</option>)}
              </Select>
            </div>
            <p className="text-body text-dim tabular-nums">
              {cost && <>You paid <b className="text-txt">{isHidden() ? "$•••••" : priceText(cost)}</b>. </>}
              {now && <>It&apos;s <b className="text-txt">{priceText(now)}</b> now</>}
              {cost && now && <>, <b className={now >= cost ? "text-up" : "text-down"}>{fmtPct((now / cost - 1) * 100)}</b></>}{now && "."}
            </p>
          </div>

          {!cost ? (
            <Empty action={{ label: "Add what you paid", onClick: () => navigate({ tab: "wealth", anchor: "sec-wealth" }) }}>
              A plan is measured from what you paid for {h.symbol}, and Aero doesn&apos;t have that yet.
            </Empty>
          ) : (
            <div className="grid gap-5 lg:grid-cols-2 lg:gap-8 items-start">
              <div className="space-y-2">
                <h3 className="text-body font-bold text-txt" id="plan-pick">Pick a plan</h3>
                <div role="radiogroup" aria-labelledby="plan-pick" className="space-y-2">
                  {ready.map((r, i) => (
                    <button key={r.name} type="button" role="radio" aria-checked={i === choice} onClick={() => change({ ...plan, steps: r.steps })} className={card(i === choice)}>
                      <Dot on={i === choice} />
                      <span className="min-w-0">
                        <span className="block text-body font-semibold text-txt">{r.name}</span>
                        <span className="block text-note text-dim leading-snug tabular-nums">{r.sub}</span>
                      </span>
                    </button>
                  ))}
                  <button type="button" role="radio" aria-checked={custom} aria-haspopup="dialog" onClick={() => { haptic(); setEditing(true); }} className={card(custom)}>
                    <Dot on={custom} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-semibold text-txt">My own steps</span>
                      <span className="block text-note text-dim leading-snug">{custom ? "Tap to change these steps." : "Set your own prices and amounts."}</span>
                    </span>
                    <Pencil size={15} aria-hidden className="shrink-0 text-faint" />
                  </button>
                </div>
              </div>

              <div className="space-y-4 min-w-0">
                <div>
                  <h3 className="text-body font-bold text-txt">What happens</h3>
                  {plan.steps.length === 0 ? (
                    <p className="mt-1 text-body text-dim">Pick a plan to see each step and what it pays.</p>
                  ) : (
                    <ol className="mt-2">
                      {plan.steps.map((s, i) => {
                        const hit = now != null && now >= s.price;
                        return (
                          <li key={i} className="relative flex gap-3 pb-4">
                            <span aria-hidden className="absolute left-[13px] top-7 bottom-0 w-0.5 bg-edge2" />
                            <span aria-hidden className={`relative size-7 shrink-0 rounded-full flex items-center justify-center text-note font-bold tabular-nums ${hit ? "bg-up text-on-up" : "bg-panel2 text-txt"}`}>{hit ? <Check size={15} strokeWidth={3} /> : i + 1}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-head font-semibold text-txt tabular-nums">At {priceText(s.price)}</span>
                              <span className="block text-note text-dim tabular-nums">{hit ? "Reached" : now ? `${fmtPct((s.price / now - 1) * 100, 0)} from here` : ""}</span>
                            </span>
                            <span className="text-right">
                              <span className="block text-head font-semibold text-txt tabular-nums">Sell {pctText(s.pct)}</span>
                              <span className="block text-note text-dim tabular-nums">{fmtUsd((h.qty * s.pct * s.price) / 100)}</span>
                            </span>
                          </li>
                        );
                      })}
                      <li className="flex gap-3">
                        <span aria-hidden className="size-7 shrink-0 rounded-full border-2 border-edge2" />
                        <span className="min-w-0 flex-1 text-body text-txt leading-snug tabular-nums pt-0.5">
                          {kept > 0.05 ? <>Keep {pctText(kept)}, {fmtQty((h.qty * kept) / 100, 4)} {h.symbol}. </> : "All sold. "}
                          <span className="text-dim">You&apos;d have taken out <b className="text-txt">{fmtUsd(out)}</b>, against {fmtUsd(h.qty * cost)} paid for all of it.</span>
                        </span>
                      </li>
                    </ol>
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="text-body font-bold text-txt">Warn me if it falls below what I paid</h3>
                  <Seg label="Warn me if it falls below what I paid" value={plan.stop} onChange={(v) => change({ ...plan, stop: v })}
                       options={stops.map((v) => [v, v ? `${pctText(v)}` : "Off"] as const)} />
                  {(plan.stop > 0 || plan.trail > 0) && (
                    <p className="text-note text-dim tabular-nums">
                      {plan.stop > 0 && <>That&apos;s {isHidden() ? "that far under your cost" : priceText(cost * (1 - plan.stop / 100))}{now && now <= cost * (1 - plan.stop / 100) ? ", and it's already there" : ""}. </>}
                      {plan.trail > 0 && <>You also get a warning {pctText(plan.trail)} below its 3-month high.</>}
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <FieldError msg={err} />
                  {(changed || !active) && (
                    <button type="button" className="btn btn-primary btn-lg w-full" onClick={save} disabled={saving || !changed}>
                      {saving ? "Saving…" : active ? "Save changes" : "Turn on this plan"}
                    </button>
                  )}
                  {active && !changed && <p className="flex items-center gap-2 text-body text-txt"><Check size={16} aria-hidden className="text-up shrink-0" />This plan is on. You&apos;ll get a notification at each step.</p>}
                  {active && <button type="button" className="btn btn-lg btn-quiet-danger w-full" disabled={saving} onClick={() => put(null, `${h.symbol} plan is off`)}>Turn off</button>}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {editing && h && cost && <StepsSheet h={h} cost={cost} plan={plan} onClose={() => setEditing(false)} onDone={(p) => { setEditing(false); change(p); }} />}
    </section>
  );
}
