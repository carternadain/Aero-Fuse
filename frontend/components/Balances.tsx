"use client";

// Every number you type in yourself, on one sheet: fix the ones that changed, and one tap says the rest still hold.

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { accountsChanged, haptic, on, toast } from "@/lib/bus";
import { refreshLive, type Account } from "@/lib/live";
import { usePrivacy } from "@/lib/privacy";
import { apiError, money } from "./cashShared";
import Skeleton from "./Skeleton";
import { Empty, FieldError, Sheet, SheetActions } from "./ui";

const DAY = 86_400_000;
function age(iso: string): string {
  const d = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / DAY);
  if (d <= 0) return "Checked today";
  if (d === 1) return "Checked yesterday";
  return d < 60 ? `Checked ${d} days ago` : `Checked ${Math.round(d / 30.4)} months ago`;
}
/** "$1,250.50" -> 1250.5; anything that isn't a balance -> null */
function read(raw: string): number | null {
  const t = raw.replace(/[$,\s]/g, "");
  return /^(\d+\.?\d*|\.\d+)$/.test(t) && +t <= 1e9 ? Math.round(+t * 100) / 100 : null;
}

function BalancesSheet({ onClose }: { onClose: () => void }) {
  const hidden = usePrivacy();
  const [rows, setRows] = useState<Account[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    setFailed(false);
    api.get<{ accounts: Account[] }>("/api/accounts").then((d) => setRows(d.accounts)).catch(() => setFailed(true));
  };
  useEffect(load, []);

  const value = (a: Account) => (typed[a.id]?.trim() ? read(typed[a.id]) : a.balance); // left empty: no change
  const changed = (rows ?? []).filter((a) => { const v = value(a); return v == null || v !== a.balance; });
  const bad = changed.filter((a) => value(a) == null);
  const diff = changed.reduce((t, a) => t + ((value(a) ?? a.balance) - a.balance) * (a.kind === "liability" ? -1 : 1), 0);

  const save = async () => {
    setTried(true);
    if (!rows || bad.length || busy) return;
    setBusy(true); setErr(null);
    try {
      await api.post("/api/accounts/check", { accounts: rows.map((a) => ({ id: a.id, balance: changed.includes(a) ? value(a) : null })) });
      haptic(); onClose(); accountsChanged(); refreshLive();
      toast(changed.length ? `Updated ${changed.length === 1 ? changed[0].name : `${changed.length} balances`}` : "All balances are up to date");
    } catch (e) { setErr(apiError(e)); setBusy(false); }
  };

  const group = (kind: Account["kind"], title: string) => {
    const list = (rows ?? []).filter((a) => a.kind === kind);
    return list.length > 0 && (
      <fieldset key={kind}>
        <legend className="text-note font-semibold text-dim pt-1">{title}</legend>
        {list.map((a) => {
          const v = value(a), d = v == null ? 0 : v - a.balance;
          return (
            <label key={a.id} className="flex items-center gap-3 min-h-[60px] py-1.5 border-b border-edge last:border-b-0">
              <span className="flex-1 min-w-0">
                <span className="block text-head font-medium text-txt truncate">{a.name}</span>
                <span className="block text-note text-dim tabular-nums">{d ? <>{d > 0 ? "Up" : "Down"} {money(Math.abs(d), { cents: Math.abs(d) < 10 })}</> : age(a.updated_at)}</span>
              </span>
              <input className="field !w-36 text-right tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="next"
                     placeholder={money(a.balance, { cents: a.balance % 1 !== 0 })} aria-invalid={tried && v == null}
                     value={typed[a.id] ?? (hidden ? "" : a.balance.toLocaleString("en-US", { maximumFractionDigits: 2 }))}
                     onFocus={(e) => e.target.select()} onChange={(e) => setTyped((t) => ({ ...t, [a.id]: e.target.value }))} />
            </label>
          );
        })}
      </fieldset>
    );
  };

  return (
    <Sheet title="Are these still right?" onClose={onClose}>
      {!rows ? (failed ? <Empty retry={load}>Couldn&apos;t load your accounts.</Empty>
        : <div className="p-4 space-y-3" role="status" aria-label="Loading your accounts">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>)
        : !rows.length ? <Empty>No balances to check. Accounts you add by hand on the Wealth tab show up here.</Empty>
        : (
          <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
            {group("asset", "What you have")}
            {group("liability", "What you owe")}
            {tried && bad.length > 0 && <FieldError msg={`Enter ${bad[0].name} as a number, like 1,250.`} />}
            {!bad.length && Math.abs(diff) >= 0.005 && <p aria-live="polite" className="text-body text-dim">Your net worth goes {diff > 0 ? "up" : "down"} <b className="text-txt tabular-nums">{money(Math.abs(diff), { cents: Math.abs(diff) < 10 })}</b>.</p>}
            <SheetActions error={err} busy={busy} submit={changed.length ? `Save ${changed.length === 1 ? "1 change" : `${changed.length} changes`}` : "All still right"} />
          </form>
        )}
    </Sheet>
  );
}

/** Mount once: opens on openBalances(). */
export default function BalancesHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => on<null>("app:balances", () => setOpen(true)), []);
  return open ? <BalancesSheet onClose={() => setOpen(false)} /> : null;
}
