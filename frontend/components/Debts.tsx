"use client";

// Everything you owe on one page: what it costs you a month, when it's gone, and what a bit extra would change.
// Balances live on your accounts, payments on your Cash plan; this page only brings them together.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { accountsChanged, haptic, onAccountsChanged, toast } from "@/lib/bus";
import { monthFromNow, monthlyInterest, payOff, spanWords, type Debt, type Payoff } from "@/lib/debts";
import { refreshLive } from "@/lib/live";
import { usePrivacy } from "@/lib/privacy";
import { parseAmount } from "./AutoInvest";
import CashItemSheet from "./CashItemSheet";
import { apiError, money, type CashItem, type CashPayload } from "./cashShared";
import Select from "./Select";
import Skeleton from "./Skeleton";
import { Empty, FieldError, Sheet, SheetActions } from "./ui";

const EXTRAS = [0, 50, 100, 250];
const round = (n: number) => money(Math.round(n));

type Open = { k: "debt"; debt: Debt | null } | { k: "pay"; item: CashItem | null; id: number };

/** What you owe month by month: today's plan dashed, with the extra solid. Both reach the floor when it's all paid. */
function Countdown({ base, plan, extra }: { base: Payoff; plan: Payoff; extra: number }) {
  const W = 600, H = 150, PAD = 4;
  const done = Math.max(base.months ?? 0, plan.months ?? 0) || 60;
  const span = Math.max(6, Math.min(done, base.months == null ? Math.max(60, plan.months ?? 0) : done));
  const at = (p: Payoff, i: number) => p.owed[Math.min(i, p.owed.length - 1)];
  const top = Math.max(base.owed[0], at(base, span)) || 1;
  const line = (p: Payoff) => Array.from({ length: span + 1 }, (_, i) => `${i ? "L" : "M"}${((i / span) * W).toFixed(1)} ${(PAD + (1 - at(p, i) / top) * (H - PAD * 2)).toFixed(1)}`).join("");
  return (
    <figure className="mt-5">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full h-36" role="img"
           aria-label={`What you owe over time${plan.months != null ? `, reaching zero in ${monthFromNow(plan.months)}` : ""}`}>
        <path d={`${line(plan)}L${W} ${H - PAD}L0 ${H - PAD}Z`} fill="var(--color-up)" fillOpacity="0.12" />
        <line x1="0" x2={W} y1={H - PAD} y2={H - PAD} stroke="var(--color-edge2)" vectorEffect="non-scaling-stroke" />
        {extra > 0 && <path d={line(base)} fill="none" stroke="var(--color-faint)" strokeWidth="2" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />}
        <path d={line(plan)} fill="none" stroke="var(--color-up)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="flex justify-between gap-3 mt-1.5 text-caption text-dim">
        <span>Now</span>
        {extra > 0 && <span className="flex items-center gap-3">
          <span className="flex items-center gap-1.5"><span aria-hidden className="w-4 border-t-2 border-dashed border-faint" />Today&apos;s plan</span>
          <span className="flex items-center gap-1.5"><span aria-hidden className="w-4 border-t-2 border-up" />With {money(extra)} extra</span>
        </span>}
        <span>{monthFromNow(span)}</span>
      </figcaption>
    </figure>
  );
}

export default function Debts() {
  usePrivacy();
  const [d, setD] = useState<CashPayload | null>(null);
  const [failed, setFailed] = useState(false);
  const [extra, setExtra] = useState(0);
  const [other, setOther] = useState<string | null>(null); // typing your own amount
  const [open, setOpen] = useState<Open | null>(null);
  const load = useCallback(() => { setFailed(false); api.get<CashPayload>("/api/cash").then(setD).catch(() => setFailed(true)); }, []);
  useEffect(() => { load(); return onAccountsChanged(load); }, [load]);

  const debts = useMemo<Debt[]>(() => (d?.accounts ?? []).filter((a) => a.kind === "liability" && a.balance > 0).map((a) => ({
    id: a.id, name: a.name, category: a.category, balance: a.balance, rate: a.rate ?? null,
    payment: d!.items.filter((i) => i.type === "debt" && i.account_id === a.id && !i.paused).reduce((t, i) => t + i.monthly, 0),
  })).sort((a, b) => b.balance - a.balance), [d]);
  const base = useMemo(() => payOff(debts), [debts]);
  const plan = useMemo(() => (extra ? payOff(debts, extra) : base), [debts, extra, base]);

  if (!d) return failed ? <section className="panel"><Empty retry={load}>Couldn&apos;t load what you owe.</Empty></section>
    : <div className="space-y-4" role="status" aria-label="Loading what you owe"><Skeleton className="h-20 w-72" /><Skeleton className="h-36" /><Skeleton className="h-40" /></div>;

  const close = () => setOpen(null);
  const saved = (msg: string) => { haptic(); close(); toast(msg); load(); accountsChanged(); refreshLive(); };
  const sheets = <>
    {open?.k === "debt" && <DebtSheet debt={open.debt} onClose={close} onSaved={saved} />}
    {open?.k === "pay" && <CashItemSheet item={open.item} defaultType="debt" defaultAccount={d.accounts.find((a) => a.id === open.id)} accounts={d.accounts} onClose={close} onSaved={() => saved("Payment saved")} />}
  </>;

  if (!debts.length) return <>
    <section className="panel"><Empty action={{ label: "Add something you owe", onClick: () => setOpen({ k: "debt", debt: null }) }}>
      You don&apos;t owe anything here. Add a card, a loan or margin and Aero shows what it costs and when it&apos;s gone.
    </Empty></section>{sheets}
  </>;

  const total = debts.reduce((t, x) => t + x.balance, 0);
  const cost = debts.reduce((t, x) => t + monthlyInterest(x), 0);
  const stuck = debts.filter((x) => base.gone[x.id] == null);
  const sooner = base.months != null && plan.months != null ? base.months - plan.months : null;
  const less = base.months != null && plan.months != null ? base.interest - plan.interest : 0;
  const pickOther = (raw: string) => { setOther(raw); const a = parseAmount(raw); setExtra(a.value ?? 0); };

  return (
    <div className="space-y-6">
      <div>
        <div className="font-display text-[46px] sm:text-[56px] leading-none text-txt tabular-nums">{money(total)}</div>
        <p className="mt-2.5 text-head text-dim leading-relaxed text-pretty">
          {cost >= 0.5 ? <>It costs you about <b className="text-txt tabular-nums">{round(cost)} a month</b> in interest. </> : debts.some((x) => x.rate == null) ? <>Add the interest rates to see what it costs you. </> : <>None of it charges interest. </>}
          {base.months != null ? <>You&apos;re done in <b className="text-txt">{monthFromNow(base.months)}</b>.</>
            : stuck.length === debts.length ? <>Nothing is set to pay it down yet.</>
            : <>{stuck.map((x) => x.name).join(" and ")} {stuck.length === 1 ? "isn't" : "aren't"} going down yet.</>}
        </p>
      </div>

      <section aria-labelledby="extra-h">
        <h2 id="extra-h" className="text-head font-semibold text-txt">What if you paid a little extra each month?</h2>
        <div className="mt-2.5 flex flex-wrap gap-2 items-center">
          {EXTRAS.map((n) => (
            <button key={n} type="button" className="chip" aria-pressed={other == null && extra === n} onClick={() => { haptic(); setOther(null); setExtra(n); }}>{n ? `+${money(n)}` : "Nothing extra"}</button>
          ))}
          {other == null ? <button type="button" className="chip" onClick={() => { setOther(""); setExtra(0); }}>Other</button>
            : <input className="field !w-28 tabular-nums" inputMode="decimal" autoFocus autoComplete="off" placeholder="$75" aria-label="Extra each month" value={other} onChange={(e) => pickOther(e.target.value)} />}
        </div>
        <p aria-live="polite" className="mt-3 min-h-[3.2em] text-head text-dim leading-relaxed text-pretty">
          {!extra ? <>Extra goes to the highest rate first. When one is paid off, its payment moves to the next.</>
            : plan.months == null ? <>That still isn&apos;t enough to clear all of it.</>
            : sooner == null ? <>Everything would be gone in <b className="text-txt">{monthFromNow(plan.months)}</b>.</>
            : <>Done <b className="text-txt">{sooner > 0 ? `${spanWords(sooner)} sooner` : "in the same month"}</b>{less >= 1 && <>, with <b className="text-up tabular-nums">{round(less)}</b> less interest</>}.</>}
        </p>
        <Countdown base={base} plan={plan} extra={extra} />
      </section>

      <section className="panel" aria-labelledby="owe-h">
        <div className="panel-head">
          <h2 id="owe-h" className="panel-title">What you owe</h2>
          <button className="btn btn-primary btn-icon" aria-label="Add something you owe" onClick={() => setOpen({ k: "debt", debt: null })}><Plus size={16} aria-hidden /></button>
        </div>
        <ul className="divide-y divide-edge">
          {debts.map((x) => {
            const i = monthlyInterest(x), when = plan.gone[x.id];
            const item = d.items.find((it) => it.type === "debt" && it.account_id === x.id) ?? null;
            return (
              <li key={x.id} className="px-4 pt-1 pb-3">
                <button type="button" onClick={() => { haptic(); setOpen({ k: "debt", debt: x }); }} aria-label={`Edit ${x.name}`}
                        className="w-full min-h-12 flex items-center gap-3 text-left rounded-lg focus-visible:outline-2 focus-visible:outline-cyan">
                  <span className="flex-1 min-w-0 truncate text-head font-semibold text-txt">{x.name}</span>
                  <span className="text-head font-semibold tabular-nums text-txt">{money(x.balance)}</span>
                  <ChevronRight size={16} className="text-faint shrink-0" aria-hidden />
                </button>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-note text-dim leading-relaxed tabular-nums">
                    {x.rate == null ? "No interest rate set" : x.rate === 0 ? "No interest" : `${x.rate}% a year, ${i < 10 ? money(i, { cents: true }) : round(i)} a month in interest`}
                    <br />
                    {x.payment > 0 ? <>{round(x.payment)} a month{when != null ? `, gone in ${monthFromNow(when)}` : ", which doesn't cover the interest"}</>
                      : when != null ? <>Gone in {monthFromNow(when)} with the extra</> : i > 0 ? <>No payment set, so it keeps growing</> : <>No payment set</>}
                  </p>
                  <button type="button" className="btn shrink-0" onClick={() => { haptic(); setOpen({ k: "pay", item, id: x.id }); }}>{item ? "Payment" : "Add a payment"}</button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      <p className="text-note text-dim leading-relaxed">Assumes rates and payments stay as they are and nothing new is borrowed.</p>
      {sheets}
    </div>
  );
}

const TYPES = [["credit_card", "Credit card"], ["loan", "Loan"], ["other", "Margin or other"]] as const;

function DebtSheet({ debt, onClose, onSaved }: { debt: Debt | null; onClose: () => void; onSaved: (msg: string) => void }) {
  const [name, setName] = useState(debt?.name ?? "");
  const [bal, setBal] = useState(debt ? String(debt.balance) : "");
  const [rate, setRate] = useState(debt?.rate != null ? String(debt.rate) : "");
  const [cat, setCat] = useState(debt?.category ?? "credit_card");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const types = TYPES.some(([k]) => k === cat) ? TYPES : [...TYPES, [cat, "Keep as it is"] as const];
  const b = debt && Number(bal.replace(/[$,\s]/g, "")) === 0 && bal.trim() ? { value: 0, error: null } : parseAmount(bal);
  const r = rate.trim() ? Number(rate.replace(/[%\s]/g, "")) : null;
  const errs = { name: name.trim() ? null : "Give it a name, like Visa.", bal: b.error, rate: r != null && !(r >= 0 && r <= 100) ? "Enter the yearly rate as a number, like 8.5." : null };

  const save = async () => {
    setTried(true);
    if (errs.name || errs.bal || errs.rate || busy) return;
    setBusy(true); setErr(null);
    const body = { name: name.trim(), category: cat, kind: "liability", balance: b.value, rate: r };
    try {
      if (debt) await api.patch(`/api/accounts/${debt.id}`, body); else await api.post("/api/accounts", body);
      onSaved(b.value === 0 ? `${body.name} is paid off` : debt ? "Saved" : `Added ${body.name}`);
    } catch (e) { setErr(apiError(e)); setBusy(false); }
  };

  return (
    <Sheet title={debt ? debt.name : "What do you owe?"} onClose={onClose}>
      <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="field-wrap"><span className="field-label">Name</span>
          <input className="field" autoComplete="off" autoFocus={!debt} placeholder="Visa, car loan, margin" value={name} aria-invalid={tried && !!errs.name} onChange={(e) => setName(e.target.value)} /></label>
        {tried && <FieldError msg={errs.name} />}
        <div className="grid grid-cols-2 gap-3">
          <label className="field-wrap"><span className="field-label">You owe</span>
            <input className="field tabular-nums" inputMode="decimal" autoComplete="off" placeholder="$0" value={bal} aria-invalid={tried && !!errs.bal} onChange={(e) => setBal(e.target.value)} /></label>
          <label className="field-wrap"><span className="field-label">Interest a year, %</span>
            <input className="field tabular-nums" inputMode="decimal" autoComplete="off" placeholder="8.5" value={rate} aria-invalid={tried && !!errs.rate} onChange={(e) => setRate(e.target.value)} /></label>
        </div>
        {tried && <FieldError msg={errs.bal ?? errs.rate} />}
        <label className="field-wrap"><span className="field-label">Type</span>
          <Select className="field" value={cat} onChange={setCat}>{types.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></label>
        <SheetActions error={err} busy={busy} submit={debt ? "Save" : "Add it"} />
      </form>
    </Sheet>
  );
}
