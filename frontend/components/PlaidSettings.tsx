"use client";

// Settings › Linked accounts: link a brokerage, bank or card through Plaid, choose where each of its
// accounts lands in Aero, and remove a link. Syncing itself happens in Update holdings › Sync,
// where every change is shown before anything saves.

import { useCallback, useEffect, useState } from "react";
import { Building2, CandlestickChart, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { haptic, toast } from "@/lib/bus";
import { needsSignIn, openLink, plaidMessage, type PlaidAccount, type PlaidItem, type PlaidStatus } from "@/lib/plaid";
import { askConfirm } from "./DialogHost";
import Select from "./Select";

const ago = (iso: string | null) => {
  if (!iso) return "Not synced yet";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "Synced just now";
  if (m < 60) return `Synced ${m} min ago`;
  if (m < 48 * 60) return `Synced ${Math.round(m / 60)} h ago`;
  return `Synced ${new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
};

export default function PlaidSettings({ onSync }: { onSync: () => void }) {
  const [st, setSt] = useState<PlaidStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => api.get<PlaidStatus>("/api/plaid/status").then(setSt)
    .catch(() => setErr("Couldn't load your linked accounts. Close Settings and try again.")), []);
  useEffect(() => { load(); }, [load]);

  const link = async (kind: "invest" | "bank", itemId?: string) => {
    if (!st?.link_js) return;
    haptic(); setErr(null); setBusy(itemId ?? kind);
    try {
      const r = await openLink(kind, st.link_js, itemId);
      if (r.ok) {
        setSt(r.status);
        toast(itemId ? "Signed in again." : "Linked. Check where each account goes, then sync.");
      } else if (!r.cancelled) setErr(r.message ?? "Plaid closed with an error. Try again.");
    } catch (e) { setErr(plaidMessage(e)); }
    setBusy(null);
  };

  const remove = async (it: PlaidItem) => {
    const left = st?.limit ? ` It still counts toward your ${st.limit} free links.` : "";
    if (!(await askConfirm(`Remove the ${it.institution || "linked"} login? What's already saved in Aero stays.${left}`, true, "Remove"))) return;
    setBusy(it.item_id); setErr(null);
    try { setSt(await api.del<PlaidStatus>(`/api/plaid/items/${encodeURIComponent(it.item_id)}`)); toast("Link removed."); }
    catch (e) { setErr(plaidMessage(e)); }
    setBusy(null);
  };

  const retarget = async (a: PlaidAccount, v: string) => {
    const body = v === "skip" ? { target: "skip" }
      : v.startsWith("h:") ? { target: "holdings", label: v.slice(2) }
      : { target: "balance", aero_account_id: v === "b:new" ? null : Number(v.slice(2)) };
    setErr(null);
    try { setSt(await api.patch<PlaidStatus>(`/api/plaid/accounts/${encodeURIComponent(a.account_id)}`, body)); }
    catch (e) { setErr(plaidMessage(e)); }
  };

  if (!st) return err ? <p role="alert" className="text-body text-down px-1">{err}</p>
    : <div className="space-y-2" aria-busy="true">{[0, 1].map((i) => <div key={i} className="skeleton h-24" />)}</div>;

  if (st.demo) return <p className="text-body text-dim px-1">Linking is off in the demo.</p>;

  if (!st.configured) return (
    <div className="rounded-xl border border-edge bg-panel p-4 space-y-2">
      <p className="text-head font-semibold text-txt">Plaid isn&apos;t set up on the server yet</p>
      <p className="text-body text-dim leading-snug">
        Add your Plaid keys to the server&apos;s <code className="text-txt">.env</code> and restart it. They&apos;re under Developers › Keys in Plaid&apos;s dashboard.
      </p>
      <pre className="rounded-lg bg-bg border border-edge p-3 text-note text-txt tabular-nums overflow-x-auto">{"PLAID_CLIENT_ID=…\nPLAID_SECRET=…"}</pre>
    </div>
  );

  const used = st.used ?? 0, limit = st.limit ?? null, full = limit != null && used >= limit;
  const accounts = st.aero_accounts ?? [];
  const valueOf = (a: PlaidAccount) => a.target === "skip" ? "skip" : a.target === "holdings" ? `h:${a.label}` : a.aero_account_id ? `b:${a.aero_account_id}` : "b:new";
  const anyTarget = st.items.some((it) => it.accounts.some((a) => a.target !== "skip"));

  return (
    <div className="space-y-6">
      <div>
        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2">
          <button type="button" className="btn btn-lg justify-start" disabled={!!busy || full} onClick={() => link("invest")}>
            {busy === "invest" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <CandlestickChart size={16} aria-hidden />}
            Link a brokerage
          </button>
          <button type="button" className="btn btn-lg justify-start" disabled={!!busy || full} onClick={() => link("bank")}>
            {busy === "bank" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Building2 size={16} aria-hidden />}
            Link a bank or card
          </button>
        </div>
        {limit != null && (
          <div className="px-1 pt-3">
            <div className="flex gap-1" aria-hidden>
              {Array.from({ length: limit }, (_, i) => <span key={i} className={`h-1.5 flex-1 rounded-full ${i < used ? "bg-up" : "bg-edge2"}`} />)}
            </div>
            <p className="pt-1.5 text-note text-dim leading-snug">
              <span className="tabular-nums text-txt">{used} of {limit}</span> free links used. Removing a link doesn&apos;t give it back, so link each login once.
            </p>
          </div>
        )}
      </div>

      {err && <p role="alert" className="text-body text-down px-1">{err}</p>}

      {st.items.length === 0
        ? <p className="text-body text-dim px-1 leading-snug">Nothing linked yet. Plaid opens its own sign-in window, so Aero never sees your password.</p>
        : st.items.map((it) => (
          <section key={it.item_id} aria-label={it.institution || "Linked login"}>
            <div className="flex items-baseline gap-2 px-4 pb-1.5">
              <h3 className="text-note font-semibold text-dim truncate">{it.institution || "Linked login"}</h3>
              <span className="ml-auto text-note text-faint shrink-0">{ago(it.last_sync)}</span>
            </div>
            <div className="rounded-xl border border-edge bg-panel overflow-hidden divide-y divide-edge">
              {it.error && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 bg-warn/10">
                  <p className="flex-1 basis-48 text-body text-txt leading-snug">
                    {needsSignIn(it.error) ? "This login needs you to sign in again." : `The last sync failed (${it.error}).`}
                  </p>
                  {needsSignIn(it.error) && (
                    <button type="button" className="btn" disabled={!!busy} onClick={() => link(it.kind, it.item_id)}>
                      {busy === it.item_id ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RefreshCw size={14} aria-hidden />}Sign in again
                    </button>
                  )}
                </div>
              )}
              {it.accounts.map((a) => {
                const kind = a.type === "depository" ? "asset" : "liability";
                return (
                  <div key={a.account_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
                    <span className="flex-1 basis-40 min-w-0">
                      <span className="block text-head text-txt truncate">{a.name || a.subtype || "Account"}</span>
                      <span className="block text-note text-dim tabular-nums">{[a.subtype, a.mask && `••${a.mask}`].filter(Boolean).join(" · ")}</span>
                    </span>
                    <label className="basis-48 grow sm:grow-0 sm:w-60">
                      <span className="block mb-1 text-note text-dim">{a.type === "investment" ? "Holdings go to" : "Balance goes to"}</span>
                      <Select className="field" value={valueOf(a)} onChange={(v) => retarget(a, v)}>
                        {a.type === "investment" ? (
                          <>
                            {[...new Set([...(st.labels ?? []), ...(a.target === "holdings" ? [a.label] : [])])].map((l) =>
                              <option key={l} value={`h:${l}`}>{l}</option>)}
                          </>
                        ) : a.type === "depository" || a.type === "credit" || a.type === "loan" ? (
                          <>
                            {accounts.filter((x) => x.kind === kind && !/margin/i.test(x.name)).map((x) => <option key={x.id} value={`b:${x.id}`}>{x.name}</option>)}
                            <option value="b:new">New {kind === "asset" ? "account" : "debt"} in Aero</option>
                          </>
                        ) : null}
                        <option value="skip">Don&apos;t bring in</option>
                      </Select>
                    </label>
                  </div>
                );
              })}
              <button type="button" onClick={() => remove(it)} disabled={!!busy}
                      className="w-full flex items-center justify-center gap-2 min-h-11 text-body font-semibold text-down hover:bg-panel2/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                {busy === it.item_id ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Trash2 size={15} aria-hidden />}Remove link
              </button>
            </div>
          </section>
        ))}

      {st.items.length > 0 && (
        <div className="space-y-1.5">
          <button type="button" className="btn btn-primary btn-lg w-full" disabled={!anyTarget || !!busy}
                  onClick={() => { haptic(); onSync(); }}>
            <RefreshCw size={16} aria-hidden />Review and sync
          </button>
          <p className="px-4 text-note text-dim leading-snug">
            You see every change before it saves. Cash in a brokerage is left out, and your own average costs are kept.
          </p>
        </div>
      )}
    </div>
  );
}
