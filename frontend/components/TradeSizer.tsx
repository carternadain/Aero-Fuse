"use client";

// Size a futures trade from where you'd get in and where you're wrong. Risk is 1% of the
// account; size = risk / (stop distance + 0.1% round-trip fees); leverage is 10x or less and
// lower for wide stops, so liquidation sits far past the stop; the target is 2x the stop.
// Self-contained (own data from /api/toobit/sizer) so it can sit on any page.

import { useCallback, useEffect, useId, useState } from "react";
import { Calculator, OctagonAlert } from "lucide-react";
import { api } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { isHidden, MASK } from "@/lib/privacy";
import InfoTip from "./InfoTip";
import StatTile, { StatRow } from "./StatTile";
import { FieldError, Sheet, SheetActions } from "./ui";

interface SizerData {
  account: { amount: number; set: string } | null;
  today: { count: number; losses: number; net: number };
  last_sync: string | null;
}

export const RISK = 0.01;          // 1% of the account per trade
export const FEES = 0.001;         // 0.05% to open + 0.05% to close
export const MAX_LEV = 10;
export const MIN_STOP = 0.005;     // tighter than 0.5% and the size is held at the 0.5% figure
export const REWARD = 2;           // take profit at 2x the stop distance
const MMR = 0.005;                 // rough maintenance margin, for the liquidation estimate
const STOP_LOSSES = 3;             // stop for the day after this many losses
const STOP_DOWN = 0.03;            // or after losing 3% of the account in a day

export interface Plan {
  side: "long" | "short"; dist: number; risk: number; size: number; capped: boolean; lev: number;
  margin: number; loss: number; target: number; profit: number; liq: number; qty: number;
}

/** The whole calculation, kept pure so it can be checked by hand. */
export function plan(account: number, entry: number, stop: number): Plan | null {
  if (!(account > 0 && entry > 0 && stop > 0) || stop === entry) return null;
  const side = stop < entry ? "long" : "short";
  const dist = Math.abs(entry - stop) / entry;
  const risk = account * RISK;
  const full = risk / (dist + FEES);
  const cap = risk / (MIN_STOP + FEES);
  const size = Math.min(full, cap);
  // Liquidation at least 4x farther than the stop: 10x up to a 2.5% stop, 5x at 5%, 2x at 10%.
  const lev = Math.max(1, Math.min(MAX_LEV, Math.floor(1 / (4 * dist))));
  const dir = side === "long" ? 1 : -1;
  return {
    side, dist, risk, size, capped: full > cap, lev,
    margin: size / lev,
    loss: size * (dist + FEES),
    target: entry + dir * REWARD * Math.abs(entry - stop),
    profit: size * (REWARD * dist - FEES),
    liq: entry * (1 - dir * (1 / lev - MMR)),
    qty: size / entry,
  };
}

function usd(n: number, sign = false): string {
  if (isHidden()) return MASK;
  const a = Math.abs(n);
  const s = a >= 1000 ? Math.round(a).toLocaleString("en-US") : a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : sign && n > 0 ? "+" : ""}$${s}`;
}
/** Whole dollars for sizes, the way you'd type them into Toobit. */
const dollars = (n: number) => (isHidden() ? MASK : `$${Math.round(n).toLocaleString("en-US")}`);
const num = (s: string) => { const v = parseFloat(s.replace(/[$,\s]/g, "")); return Number.isFinite(v) ? v : NaN; };
const decimals = (s: string) => (s.split(".")[1]?.replace(/\D/g, "").length ?? 0);
function price(n: number, dec: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}
function qtyText(q: number): string {
  const sig = q >= 100 ? 0 : q >= 1 ? 2 : Math.min(8, 2 - Math.floor(Math.log10(q)) + 1);
  return q.toLocaleString("en-US", { maximumFractionDigits: sig });
}
const pct = (d: number) => `${(d * 100).toFixed(d < 0.1 ? 2 : 1)}%`;
const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso + "T12:00:00").getTime()) / 86400000);
const when = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export default function TradeSizer() {
  const [d, setD] = useState<SizerData | null>(null);
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [edit, setEdit] = useState(false);
  const id = useId();

  const load = useCallback(() => { api.get<SizerData>("/api/toobit/sizer").then(setD).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const acct = d?.account?.amount ?? 0;
  const e = num(entry), s = num(stop);
  const p = acct ? plan(acct, e, s) : null;
  const same = entry !== "" && stop !== "" && e === s;
  const dec = Math.max(decimals(entry), decimals(stop), e >= 1 ? 0 : 4);
  const t = d?.today;
  const halt = !!t && !!acct && (t.losses >= STOP_LOSSES || t.net <= -acct * STOP_DOWN);
  const stale = d?.account && daysSince(d.account.set) >= 7;

  return (
    <section className="panel" aria-labelledby={`${id}-t`}>
      <div className="panel-head">
        <div className="min-w-0">
          <h3 id={`${id}-t`} className="panel-title"><Calculator size={14} />Size a trade</h3>
          {d?.account && (
            <p className="text-note text-dim pl-[31px] tabular-nums">Risking 1% of {Number.isInteger(acct) ? dollars(acct) : usd(acct)}: {usd(acct * RISK)}</p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {d?.account && <button className="btn min-h-10" onClick={() => setEdit(true)}>Change</button>}
          <InfoTip topic="How the size is worked out">
            <p>You lose 1% of your account if the stop is hit, fees included. Size = that amount ÷ (how far away your stop is + 0.1% for fees).</p>
            <p>Leverage doesn&apos;t change what you win or lose. It only sets how much you put up. It stays at 10x or less, and lower for wide stops, so liquidation is at least 4 times farther away than your stop. Use isolated margin.</p>
            <p>The target is twice as far as your stop, so you can be wrong more than half the time and still come out ahead.</p>
          </InfoTip>
        </div>
      </div>

      {!d ? (
        <div className="px-4 py-6 text-body text-dim">Loading…</div>
      ) : !d.account ? (
        <AccountForm onSaved={(a) => setD({ ...d, account: a })} />
      ) : (
        <>
          {halt && t && (
            <div role="alert" className="mx-4 mt-3 flex gap-2.5 rounded-[10px] border border-down/40 bg-down/10 px-3 py-2.5">
              <OctagonAlert size={18} className="text-down shrink-0 mt-0.5" aria-hidden />
              <div className="text-body text-txt text-pretty">
                <b className="text-down">Stop for today.</b>{" "}
                {t.losses} {t.losses === 1 ? "loss" : "losses"} today, {usd(t.net, true)}. Trades made right after a loss did most of your damage this year. Come back tomorrow.
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 px-4 pt-3 pb-3">
            <PriceField label="Entry" hint="Where you get in" value={entry} onChange={setEntry} />
            <PriceField label="Stop" hint="Where you're wrong" value={stop} onChange={setStop} invalid={same} />
          </div>
          {same && <div className="px-4 pb-3"><FieldError msg="Your stop has to be above or below your entry." /></div>}

          {p ? (
            <div aria-live="polite">
              <div className="px-4 pb-3 border-t border-edge pt-3">
                <div className="text-note text-dim">
                  <span className={`text-caption font-semibold rounded px-1 py-px mr-1.5 ${p.side === "long" ? "bg-up/15 text-up" : "bg-down/15 text-down"}`}>
                    {p.side === "long" ? "Long" : "Short"}
                  </span>
                  Position size
                </div>
                <div className="text-[34px] leading-none mt-1.5 font-bold font-display tabular-nums text-txt">{dollars(p.size)}</div>
                <p className="text-note text-dim mt-1.5 tabular-nums">
                  ≈ {qtyText(p.qty)} coins · stop {pct(p.dist)} {p.side === "long" ? "below" : "above"}
                </p>
              </div>
              <StatRow className="sm:grid-cols-4 border-t border-edge !border-b-0">
                <StatTile label="Leverage" value={`${p.lev}x`} note="Isolated" />
                <StatTile label="You put up" value={usd(p.margin)} note={`Liq. near ${price(p.liq, dec)}`} />
                <StatTile label="If stopped" value={usd(-p.loss)} tone="down" note={`At ${price(s, dec)}`} />
                <StatTile label="Take profit" value={usd(p.profit, true)} tone="up" note={`At ${price(p.target, dec)}`} />
              </StatRow>
              {p.capped && (
                <p className="px-4 py-2.5 border-t border-edge text-note text-warn text-pretty" role="status">
                  That stop is very close ({pct(p.dist)}), so a normal wiggle can hit it. The size is held at {dollars(p.size)}, the most for this account.
                </p>
              )}
            </div>
          ) : (
            <p className="px-4 pb-4 text-note text-dim text-pretty">Type your entry and stop to see the size, leverage and target.</p>
          )}

          <div className="px-4 py-2.5 border-t border-edge text-note text-dim tabular-nums text-pretty space-y-1">
            {t && (
              <p>
                Today: {t.count ? <>{t.losses} of {t.count} closed lost, <span className={t.net < 0 ? "text-down" : t.net > 0 ? "text-up" : ""}>{usd(t.net, true)}</span></> : "no closed trades yet"}
                {d.last_sync ? ` · synced ${when(d.last_sync)}` : ""}. Stop after {STOP_LOSSES} losses or {usd(acct * STOP_DOWN)} down.
              </p>
            )}
            {stale && <p className="text-warn">Your account size is from {daysSince(d.account.set)} days ago. Tap Change to keep the 1% right.</p>}
          </div>
        </>
      )}

      {edit && d?.account && (
        <Sheet title="Your Toobit account" sub="What's in your futures account right now. Update it once a week so the 1% grows only when the account does." onClose={() => setEdit(false)}>
          <AccountForm start={d.account.amount} inSheet onSaved={(a) => { setD({ ...d, account: a }); setEdit(false); }} />
        </Sheet>
      )}
    </section>
  );
}

function PriceField({ label, hint, value, onChange, invalid }: {
  label: string; hint: string; value: string; onChange: (v: string) => void; invalid?: boolean;
}) {
  return (
    <label className="block space-y-1 min-w-0">
      <span className="text-note text-dim">{label}</span>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" aria-hidden>$</span>
        <input className="field !pl-6 tabular-nums min-h-11 text-body" inputMode="decimal" autoComplete="off" placeholder="0.00"
               enterKeyHint={label === "Entry" ? "next" : "done"} aria-invalid={invalid || undefined}
               value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
      <span className="block text-caption text-faint">{hint}</span>
    </label>
  );
}

function AccountForm({ start, inSheet, onSaved }: {
  start?: number; inSheet?: boolean; onSaved: (a: { amount: number; set: string }) => void;
}) {
  const [v, setV] = useState(start ? String(start) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const amount = num(v);
    if (!(amount >= 1)) { setErr("Enter what's in your account, like 640."); return; }
    setBusy(true); setErr(null);
    try {
      onSaved(await api.put<{ amount: number; set: string }>("/api/toobit/account", { amount }));
      haptic();
    } catch {
      setErr("Couldn't save that. Try again.");
    }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className={inSheet ? "space-y-3" : "px-4 py-3 space-y-3"}>
      {!inSheet && <p className="text-body text-dim text-pretty">First, how much is in your Toobit futures account? Each trade will risk 1% of it.</p>}
      <label className="block space-y-1">
        <span className="text-note text-dim">Account size</span>
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" aria-hidden>$</span>
          <input className="field !pl-6 tabular-nums min-h-11" inputMode="decimal" autoComplete="off" placeholder="640" required
                 value={v} onChange={(e) => setV(e.target.value)} />
        </div>
      </label>
      {inSheet ? <SheetActions error={err} submit="Save" busy={busy} /> : (
        <>
          <FieldError msg={err} />
          <button type="submit" disabled={busy} className="btn btn-primary btn-lg w-full sm:w-auto">{busy ? "Saving…" : "Save"}</button>
        </>
      )}
    </form>
  );
}
