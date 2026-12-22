"use client";

// Update holdings › Sync: ask Plaid for every linked account, show what would change in Aero, and
// save only what stays ticked. The server copies the database first, like a pasted list.

import { useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { openSettings } from "@/lib/bus";
import { needsSignIn, plaidMessage } from "@/lib/plaid";
import { fmtUsd } from "./NetWorth";

interface Change {
  id: number | null; symbol: string; display: string; kind: "stock" | "crypto" | "option";
  qty: number; old_qty: number | null; cost_basis: number | null; value: number | null; status: "new" | "update" | "same";
}
interface Missing { id: number; symbol: string; display: string; kind: string; qty: number; remove: boolean }
interface Group {
  label: string; sources: string[]; rows: Change[]; missing: Missing[];
  unmatched: { name: string; value: number }[]; cash_skipped: number; margin_tracked?: boolean;
}
interface Balance {
  key: string; account_ids: string[]; margin_account_id?: number; aero_account_id: number | null; name: string; kind: "asset" | "liability";
  old: number | null; new: number; parts: string[];
}
interface Preview { accounts: Group[]; balances: Balance[]; errors: { item_id: string; institution: string; code: string; message: string }[] }

const trim = (n: number, dp = 6) => String(+n.toFixed(dp));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const keyOf = (g: Group, c: Change) => `${g.label}|${c.kind}|${c.symbol}`;

const CHECK = "w-[18px] h-[18px] shrink-0";

export default function PlaidSync({ onPending, onSaving, onDone, onLeave }: {
  onPending: (n: number) => void; onSaving: (b: boolean) => void; onDone: (msg: string) => void; onLeave: () => void;
}) {
  const linked = () => { onLeave(); setTimeout(() => openSettings("linked"), 60); };
  const [pv, setPv] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notSet, setNotSet] = useState(false);
  const [off, setOff] = useState<Record<string, boolean>>({});       // unticked changes and balances
  const [drop, setDrop] = useState<Record<number, boolean>>({});     // remove this missing holding?
  const [saving, setSaving] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let live = true;
    setPv(null); setErr(null); setOff({}); setDrop({});
    api.get<{ configured: boolean; items: unknown[] }>("/api/plaid/status")
      .then((st) => {
        if (!st.configured || st.items.length === 0) { if (live) setNotSet(true); return; }
        return api.get<Preview>("/api/plaid/preview").then((p) => { if (live) setPv(p); });
      })
      .catch((e) => { if (live) setErr(plaidMessage(e)); });
    return () => { live = false; };
  }, [tries]);

  const gone = (m: Missing) => drop[m.id] ?? m.remove;
  const plan = useMemo(() => (pv?.accounts ?? []).map((g) => ({
    label: g.label,
    rows: g.rows.filter((c) => c.status !== "same" && !off[keyOf(g, c)]),
    remove: g.missing.filter(gone).map((m) => m.id),
  })).filter((g) => g.rows.length || g.remove.length), [pv, off, drop]); // eslint-disable-line react-hooks/exhaustive-deps
  const bals = (pv?.balances ?? []).filter((b) => !off[`b|${b.key}`] && (b.old == null || Math.abs(b.old - b.new) > 0.005));
  const rowsN = plan.reduce((n, g) => n + g.rows.length, 0), removeN = plan.reduce((n, g) => n + g.remove.length, 0);
  const count = rowsN + removeN + bals.length;

  useEffect(() => { onPending(count); }, [count, onPending]);

  const save = async () => {
    setSaving(true); onSaving(true); setErr(null);
    try {
      const r = await api.post<{ updated: number; added: number; removed: number; balances: number }>("/api/plaid/apply", {
        holdings: plan.map((g) => ({ label: g.label, remove: g.remove,
          rows: g.rows.map((c) => ({ id: c.id, symbol: c.symbol, kind: c.kind, qty: c.qty, cost_basis: c.cost_basis })) })),
        balances: bals.map((b) => ({ account_ids: b.account_ids, margin_account_id: b.margin_account_id ?? null, balance: b.new })),
      });
      onSaving(false);
      const parts = [r.updated + r.added && plural(r.updated + r.added, "holding") + " updated",
                     r.removed && `${r.removed} removed`, r.balances && plural(r.balances, "balance") + " updated"].filter(Boolean);
      onDone(parts.length ? `Synced. ${parts.join(", ")}.` : "Synced.");
    } catch (e) {
      const stale = e instanceof Error && e.message.startsWith("409");
      setErr(stale ? "Your holdings changed while this was open. Some may have saved. Close this and open Sync again to see where things stand." : plaidMessage(e));
      setSaving(false); onSaving(false);
    }
  };

  const toggle = (k: string) => setOff((o) => ({ ...o, [k]: !o[k] }));

  if (notSet) return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-6 text-center space-y-3">
      <p className="text-head text-txt">Link Robinhood, your bank or a card once, and syncing takes one tap.</p>
      <p className="text-body text-dim">Plaid opens its own sign-in window, so Aero never sees your password.</p>
      <button type="button" className="btn btn-primary btn-lg" onClick={linked}>Open Linked accounts</button>
    </div>
  );

  const nothing = pv && count === 0 && pv.errors.length === 0;

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
        {err && <p role="alert" className="text-body text-down px-1">{err}</p>}
        {!pv && !err && (
          <div className="space-y-2" aria-busy="true">
            <p className="text-body text-dim px-1 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden />Asking Plaid for your accounts…</p>
            {[0, 1, 2].map((i) => <div key={i} className="skeleton h-16" />)}
          </div>
        )}

        {pv?.errors.map((e) => (
          <div key={e.item_id} role="alert" className="rounded-2xl border border-warn/40 bg-warn/10 p-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="flex-1 basis-52 text-body text-txt leading-snug">
              {e.institution || "A linked login"}: {needsSignIn(e.code) ? "sign in again to keep syncing." : e.message}
            </p>
            {needsSignIn(e.code) && <button type="button" className="btn" onClick={linked}>Sign in again</button>}
          </div>
        ))}

        {nothing && <p className="text-head text-dim px-1 py-6 text-center">Everything already matches Plaid.</p>}

        {pv?.accounts.map((g) => {
          const moved = g.rows.filter((c) => c.status !== "same"), same = g.rows.length - moved.length;
          return (
            <section key={g.label} aria-label={g.label} className="rounded-2xl border border-edge overflow-hidden">
              <div className="px-3 py-2 bg-panel2">
                <h3 className="text-note font-bold text-txt">{g.label}</h3>
                <p className="text-note text-dim truncate">From {g.sources.join(", ")}</p>
              </div>
              <ul className="divide-y divide-edge">
                {moved.map((c) => {
                  const k = keyOf(g, c), on = !off[k];
                  return (
                    <li key={k}>
                      <label className="flex items-center gap-3 px-3 min-h-11 py-1.5 text-body cursor-pointer">
                        <input type="checkbox" className={`${CHECK} accent-(--color-up)`} checked={on} onChange={() => toggle(k)} />
                        <span className="font-bold text-txt min-w-0 max-w-[45%] truncate">{c.display}</span>
                        <span className="flex-1 min-w-0 tabular-nums text-dim truncate">
                          {c.old_qty != null && Math.abs(c.old_qty - c.qty) > 1e-9 ? `${trim(c.old_qty)} to ${trim(c.qty)}` : trim(c.qty)}
                          {c.cost_basis != null && <span className="max-sm:hidden"> at ${trim(c.cost_basis, 2)}</span>}
                        </span>
                        <span className={`shrink-0 text-note font-semibold ${on ? "text-up" : "text-dim"}`}>{on ? (c.status === "new" ? "New" : "Update") : "Skip"}</span>
                      </label>
                    </li>
                  );
                })}
                {same > 0 && <li className="px-3 py-2 text-note text-dim">{same === 1 ? "1 other already matches." : `${same} others already match.`}</li>}
              </ul>
              {g.missing.length > 0 && (
                <>
                  <h4 className="px-3 py-2 bg-panel2 text-note font-bold text-dim border-t border-edge">Not at Plaid any more. Tick the ones you sold.</h4>
                  <ul className="divide-y divide-edge">
                    {g.missing.map((m) => (
                      <li key={m.id}>
                        <label className="flex items-center gap-3 px-3 min-h-11 text-body cursor-pointer">
                          <input type="checkbox" className={`${CHECK} accent-(--color-down)`} checked={gone(m)}
                                 onChange={(e) => setDrop((d) => ({ ...d, [m.id]: e.target.checked }))} />
                          <span className="font-bold text-txt truncate">{m.display}</span>
                          <span className="flex-1 tabular-nums text-dim">{trim(m.qty)}</span>
                          <span className={`text-note font-semibold ${gone(m) ? "text-down" : "text-dim"}`}>{gone(m) ? "Remove" : "Keep"}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {(g.unmatched.length > 0 || g.cash_skipped > 0 || (g.cash_skipped < 0 && !g.margin_tracked)) && (
                <div className="px-3 py-2 border-t border-edge text-note text-dim leading-snug space-y-0.5">
                  {g.unmatched.length > 0 && <p>Left out, no ticker at Plaid: {g.unmatched.map((u) => u.name).join(", ")}.</p>}
                  {g.cash_skipped > 0 && <p data-private>Cash here (<span className="tabular-nums">{fmtUsd(g.cash_skipped)}</span>) is left out.</p>}
                  {g.cash_skipped < 0 && !g.margin_tracked && (
                    <p data-private>Margin owed here (<span className="tabular-nums">{fmtUsd(-g.cash_skipped)}</span>) isn&apos;t tracked. Add a debt named &ldquo;{g.label} margin&rdquo; and the next sync keeps it current.</p>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {pv && pv.balances.length > 0 && (
          <section aria-labelledby="bal-title" className="rounded-2xl border border-edge overflow-hidden">
            <h3 id="bal-title" className="px-3 py-2 bg-panel2 text-note font-bold text-txt">Balances</h3>
            <ul className="divide-y divide-edge">
              {pv.balances.map((b) => {
                const k = `b|${b.key}`, same = b.old != null && Math.abs(b.old - b.new) <= 0.005, on = !off[k] && !same;
                return (
                  <li key={k}>
                    <label className={`flex items-center gap-3 px-3 min-h-11 py-1.5 text-body ${same ? "" : "cursor-pointer"}`}>
                      <input type="checkbox" className={`${CHECK} accent-(--color-up)`} checked={on} disabled={same} onChange={() => toggle(k)} />
                      <span className="flex-1 min-w-0">
                        <span className="block font-bold text-txt truncate">{b.name}{b.aero_account_id == null && <span className="font-normal text-dim"> (new)</span>}</span>
                        <span className="block tabular-nums text-dim" data-private>
                          {b.old != null && !same ? `${fmtUsd(b.old)} to ` : ""}{fmtUsd(b.new)}{b.kind === "liability" ? " owed" : ""}
                        </span>
                        {b.parts.length > 1 && <span className="block text-note text-dim truncate">{b.parts.join(" + ")}</span>}
                      </span>
                      <span className={`shrink-0 text-note font-semibold ${on ? "text-up" : "text-dim"}`}>{same ? "No change" : on ? "Update" : "Skip"}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      <div className="border-t border-edge p-3 pb-[max(12px,env(safe-area-inset-bottom))] flex items-center gap-3">
        <p className="flex-1 text-note text-dim" aria-live="polite">
          {!pv ? "Nothing saves until you tap Save."
            : count ? [rowsN && `${rowsN} to save`, removeN && `${removeN} to remove`, bals.length && plural(bals.length, "balance")].filter(Boolean).join(", ")
            : "Nothing to save."}
        </p>
        {pv && !count
          ? <button type="button" className="btn btn-lg" onClick={() => setTries((t) => t + 1)}><RefreshCw size={15} aria-hidden />Check again</button>
          : <button type="button" className="btn btn-primary btn-lg" disabled={saving || !count} onClick={save}>
              {saving && <Loader2 size={15} className="animate-spin" aria-hidden />}Save
            </button>}
      </div>
    </>
  );
}
