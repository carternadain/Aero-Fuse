"use client";

import { useEffect, useMemo, useState } from "react";
import { onAccountsChanged, openBalances, openHoldings } from "@/lib/bus";
import { Pencil,
  Banknote, Bitcoin, Car, CreditCard, Home, Landmark, Package, PiggyBank,
  Plus, TrendingUp, type LucideIcon,
} from "lucide-react";
import { api, fmtPct, sentence } from "@/lib/api";
import Skeleton from "./Skeleton";
import { fmtQty, isHidden, MASK } from "@/lib/privacy";
import { askText } from "./DialogHost";
import SwipeRow, { deferDelete } from "./SwipeRow";
import Select from "./Select";
import { Disclosure, Empty, Seg, Sheet, SheetActions } from "./ui";

interface Account {
  id: number;
  name: string;
  category: string;
  kind: "asset" | "liability";
  balance: number;
  updated_at: string;
}

interface Holding {
  id: number;
  symbol: string;
  kind: "crypto" | "stock" | "option";
  display: string;
  multiplier: number;
  qty: number;
  cost_basis: number | null;
  label: string;
  note?: string;
  price: number | null;
  change_1d: number | null;
  value: number | null;
  pnl: number | null;
}

interface HoldingsResponse {
  holdings: Holding[];
  value: number;
  change_1d: number;
  change_1d_pct: number | null;
}

const ASSET_CATS = ["cash", "brokerage", "crypto", "retirement", "real_estate", "vehicle", "other"];
const LIAB_CATS = ["credit_card", "loan", "mortgage", "other"];

const CAT_ICONS: Record<string, LucideIcon> = {
  cash: Banknote, brokerage: TrendingUp, crypto: Bitcoin, retirement: PiggyBank,
  real_estate: Home, vehicle: Car, credit_card: CreditCard, loan: Landmark, mortgage: Home, other: Package,
};

function CatIcon({ category }: { category: string }) {
  const Icon = CAT_ICONS[category] ?? Package;
  return <Icon size={13} className="text-dim shrink-0" />;
}

export function fmtUsd(n: number): string {
  if (isHidden()) return MASK;
  const abs = Math.abs(n);
  const s = abs >= 1_000_000
    ? `$${(abs / 1_000_000).toFixed(2)}M`
    : abs >= 10_000
    ? `$${Math.round(abs).toLocaleString()}`
    : `$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  return n < 0 ? `−${s}` : s;
}

export default function NetWorth() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [totals, setTotals] = useState({ assets: 0, liabilities: 0, net_worth: 0 });
  const [hold, setHold] = useState<HoldingsResponse>({ holdings: [], value: 0, change_1d: 0, change_1d_pct: null });
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false); // first fetch answered — until then "no accounts" isn't known
  const [mode, setMode] = useState<"holding" | "account">("holding");
  const [f, setF] = useState({ name: "", kind: "asset", category: "cash", balance: "" });
  const [hf, setHf] = useState({ symbol: "", kind: "crypto", qty: "", cost_basis: "", label: "",
                                 expiry: "", strike: "", right: "C" });
  const [hiddenHold, setHiddenHold] = useState<number[]>([]);
  const [hiddenAcc, setHiddenAcc] = useState<number[]>([]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  const refresh = async () => {
    try {
      const [acc, h] = await Promise.all([
        api.get<{ accounts: Account[]; totals: typeof totals }>("/api/accounts"),
        api.get<HoldingsResponse>("/api/holdings"),
      ]);
      setAccounts(acc.accounts);
      setTotals(acc.totals);
      setHold(h);
      setLoaded(true);
    } catch { /* backend banner covers it */ }
  };

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 60000); // holdings re-mark to live prices every minute
    const off = onAccountsChanged(refresh);
    return () => { clearInterval(t); off(); };
  }, []);

  const addHolding = async () => {
    const qty = parseFloat(hf.qty.replace(/,/g, ""));
    const cost = parseFloat(hf.cost_basis.replace(/[$,]/g, ""));
    if (!hf.symbol.trim() || isNaN(qty)) { setErr("Enter a symbol and how much you hold."); return; }
    let symbol = hf.symbol.trim().toUpperCase();
    if (hf.kind === "option") {
      // Build the standard OCC contract symbol: ROOT + YYMMDD + C/P + strike x1000 (8 digits)
      const strike = parseFloat(hf.strike);
      if (!hf.expiry || isNaN(strike)) { setErr("Enter the expiration date and the strike."); return; }
      const [y, m, d] = hf.expiry.split("-");
      symbol = `${symbol}${y.slice(2)}${m}${d}${hf.right}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
    }
    await api.post("/api/holdings", {
      symbol, kind: hf.kind, qty, label: hf.label,
      cost_basis: isNaN(cost) ? null : cost,
    });
    setHf({ ...hf, symbol: "", qty: "", cost_basis: "", expiry: "", strike: "" });
    setAdding(false);
    refresh();
  };

  const editQty = async (h: Holding) => {
    if (h.note && h.price) {
      // Proxy-tracked funds (e.g. a 401(k) fund via its index ETF): update by the balance
      // your 401(k) site shows; units are re-derived from the live price.
      const v = await askText(`${h.note.split(" · ")[0]} balance`, String(Math.round(h.value ?? 0)));
      if (v == null) return;
      const bal = parseFloat(v.replace(/[$,]/g, ""));
      if (isNaN(bal) || bal < 0) return;
      await api.patch(`/api/holdings/${h.id}`, { qty: +(bal / (h.price * h.multiplier)).toFixed(6) });
      refresh();
      return;
    }
    const v = await askText(`${h.display} ${h.kind === "option" ? "contracts" : h.kind === "crypto" ? "amount" : "shares"}`, String(h.qty));
    if (v == null) return;
    const qty = parseFloat(v.replace(/,/g, ""));
    if (isNaN(qty)) return;
    await api.patch(`/api/holdings/${h.id}`, { qty });
    refresh();
  };

  const add = async () => {
    const balance = parseFloat(f.balance.replace(/[$,]/g, ""));
    if (!f.name.trim() || isNaN(balance)) { setErr("Enter a name and a balance."); return; }
    await api.post("/api/accounts", { ...f, balance });
    setF({ name: "", kind: "asset", category: "cash", balance: "" });
    setAdding(false);
    refresh();
  };

  const editBalance = async (a: Account) => {
    const v = await askText(`${a.name} balance`, String(a.balance));
    if (v == null) return;
    const balance = parseFloat(v.replace(/[$,]/g, ""));
    if (isNaN(balance)) return;
    await api.patch(`/api/accounts/${a.id}`, { balance });
    refresh();
  };

  const removeAcc = (a: Account) =>
    deferDelete({
      message: `${a.name} removed`,
      hide: () => setHiddenAcc((h) => [...h, a.id]),
      restore: () => setHiddenAcc((h) => h.filter((i) => i !== a.id)),
      commit: () => api.del(`/api/accounts/${a.id}`).then(() => { refresh(); setHiddenAcc((h) => h.filter((i) => i !== a.id)); }),
    });

  const removeHolding = (h: Holding) =>
    deferDelete({
      message: `${h.display} removed`,
      hide: () => setHiddenHold((x) => [...x, h.id]),
      restore: () => setHiddenHold((x) => x.filter((i) => i !== h.id)),
      commit: () => api.del(`/api/holdings/${h.id}`).then(() => { refresh(); setHiddenHold((x) => x.filter((i) => i !== h.id)); }),
    });

  const assets = accounts.filter((a) => a.kind === "asset" && !hiddenAcc.includes(a.id));
  const manualAssets = assets.reduce((t, a) => t + a.balance, 0);

  // Live holdings grouped by where they're held, biggest account first.
  const groups = useMemo(() => {
    const m = new Map<string, Holding[]>();
    for (const h of hold.holdings.filter((x) => !hiddenHold.includes(x.id))) {
      const k = h.label || "Other holdings";
      m.set(k, [...(m.get(k) ?? []), h]);
    }
    const sum = (rows: Holding[]) => rows.reduce((t, h) => t + (h.value ?? 0), 0);
    return [...m.entries()].sort((a, b) => sum(b[1]) - sum(a[1]));
  }, [hold.holdings, hiddenHold]);
  const liabs = accounts.filter((a) => a.kind === "liability" && !hiddenAcc.includes(a.id));

  return (
    <section className="panel flex flex-col">
      <div className="panel-head">
        <span className="panel-title">Accounts</span>
        <div className="flex items-center gap-2">
          {hold.holdings.length > 0 && <button className="btn" onClick={() => openHoldings()}><Pencil size={14} aria-hidden />Update holdings</button>}
          <button className="btn btn-primary btn-icon" onClick={() => { setErr(null); setAdding(true); }} aria-label="Add a holding or account"><Plus size={16} /></button>
        </div>
      </div>

      <div className="flex items-center justify-between px-4 min-h-12">
        <span className="text-body text-dim">Everything you own</span>
        <span className="text-head font-semibold tabular-nums text-txt">{loaded ? fmtUsd(totals.assets) : "—"}</span>
      </div>

      {/* Holdings + accounts */}
      <div className="border-t border-edge">
        {!loaded && (
          <div className="p-3 space-y-2" role="status" aria-label="Loading accounts">
            <Skeleton className="h-12 rounded-xl" /><Skeleton className="h-12 rounded-xl" /><Skeleton className="h-12 rounded-xl" />
          </div>
        )}
        {loaded && accounts.length === 0 && hold.holdings.length === 0 && (
          <Empty action={{ label: "Add your first account", onClick: () => { setErr(null); setAdding(true); } }}>
            Add what you hold, like VOO or BTC, and accounts like your bank, 401(k) and cards.
          </Empty>
        )}
        {groups.map(([label, rows]) => {
          const total = rows.reduce((t, h) => t + (h.value ?? 0), 0);
          const open = openGroups[label] ?? false;
          return (
            <div key={label}>
              <button
                onClick={() => setOpenGroups({ ...openGroups, [label]: !open })}
                aria-expanded={open}
                className="w-full flex items-center gap-2 px-4 py-2 min-h-[52px] border-t border-edge hover:bg-panel2/60 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan"
              >
                                <span className="text-body font-semibold text-txt">{label}</span>
                <span className="text-note text-dim">{rows.length} holding{rows.length === 1 ? "" : "s"}{totals.assets ? ` · ${((total / totals.assets) * 100).toFixed(0)}%` : ""}</span>
                <span className="ml-auto text-body font-semibold tabular-nums text-txt">{fmtUsd(total)}</span>
                <Disclosure open={open} />
              </button>
              {open && rows.map((h) => (
                <div key={h.id} className="border-t border-edge/60 bg-panel2/40">
                  <SwipeRow label={`Remove ${h.display}`} onDelete={() => removeHolding(h)} className="flex items-center px-4 min-h-[56px]">
                    <button type="button" onClick={() => editQty(h)} aria-label={`Change how much ${h.display} you hold`}
                            className="flex-1 min-w-0 min-h-[56px] flex items-center gap-3 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                      <span className="min-w-0 flex-1">
                        <span className="block text-body font-semibold text-txt truncate">{h.display}</span>
                        {h.note && <span className="block text-note text-dim truncate">{h.note}</span>}
                        <span className="block text-note text-dim tabular-nums truncate">
                          {fmtQty(h.qty)}{h.kind === "option" ? (h.qty === 1 ? " contract" : " contracts") : ""}
                          {h.price != null ? ` at $${h.price.toLocaleString(undefined, { maximumFractionDigits: h.price < 10 ? 4 : 2 })}` : " · no price found"}
                        </span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums">
                        <span className="block text-body font-semibold text-txt">{h.value != null ? fmtUsd(h.value) : "—"}</span>
                        {h.change_1d != null && <span className={`block text-note ${h.change_1d >= 0 ? "text-up" : "text-down"}`}>{fmtPct(h.change_1d)} today</span>}
                      </span>
                    </button>
                  </SwipeRow>
                </div>
              ))}
            </div>
          );
        })}
        {assets.length > 0 && groups.length > 0 && (
          <div className="list-head tabular-nums">
            <span className="flex items-center gap-1">Entered by hand<button type="button" className="min-h-10 px-2 font-semibold text-up rounded focus-visible:outline-2 focus-visible:outline-up" onClick={openBalances}>Check all</button></span><span>{fmtUsd(manualAssets)}</span>
          </div>
        )}
        {assets.map((a) => (
          <div key={a.id} className="border-t border-edge">
            <SwipeRow label="Delete account" onDelete={() => removeAcc(a)}
                      className="flex items-center gap-2 px-4 min-h-[52px] text-body">
              <button type="button" onClick={() => editBalance(a)} aria-label={`Change the balance of ${a.name}`}
                      className="flex min-w-0 flex-1 items-center gap-2 min-h-[52px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                <CatIcon category={a.category} />
                <span className="shrink-0 max-w-[60%] truncate text-txt">{a.name}</span>
                <span className="text-note text-dim truncate">{sentence(a.category)}</span>
                <span className="ml-auto font-semibold tabular-nums text-txt">{fmtUsd(a.balance)}</span>
              </button>
            </SwipeRow>
          </div>
        ))}
        {liabs.length > 0 && (
          <div className="list-head tabular-nums">
            <span>You owe</span><span>{fmtUsd(totals.liabilities)}</span>
          </div>
        )}
        {liabs.map((a) => (
          <div key={a.id} className="border-t border-edge">
            <SwipeRow label="Delete account" onDelete={() => removeAcc(a)}
                      className="flex items-center gap-2 px-4 min-h-[52px] text-body">
              <button type="button" onClick={() => editBalance(a)} aria-label={`Change the balance of ${a.name}`}
                      className="flex min-w-0 flex-1 items-center gap-2 min-h-[52px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                <CatIcon category={a.category} />
                <span className="shrink-0 max-w-[60%] truncate text-txt">{a.name}</span>
                <span className="text-note text-dim truncate">{sentence(a.category)}</span>
                <span className="ml-auto font-semibold tabular-nums text-down">{fmtUsd(a.balance)}</span>
              </button>
            </SwipeRow>
          </div>
        ))}
      </div>
      {adding && (
        <Sheet title={mode === "holding" ? "Add a holding" : "Add an account"} onClose={() => setAdding(false)}>
          <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); if (mode === "holding") addHolding(); else add(); }}>
            <Seg label="What to add" value={mode} onChange={(m) => { setMode(m); setErr(null); }} options={[["holding", "Holding"], ["account", "Account"]]} />
            <p className="text-body text-dim leading-snug">
              {mode === "holding"
                ? "Priced live and added to your net worth. Leave out that account's balance, or it counts twice."
                : "Anything you type in yourself, like a bank account, a 401(k) or a card."}
            </p>
            {mode === "holding" ? (<>
          <div className="grid grid-cols-2 gap-3">
            <label className="field-wrap col-span-2"><span className="field-label">Symbol</span>
              <input className="field uppercase" placeholder="BTC or VOO" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="next" value={hf.symbol}
                     onChange={(e) => setHf({ ...hf, symbol: e.target.value })} /></label>
            <label className="field-wrap"><span className="field-label">Type</span>
              <Select className="field" value={hf.kind} onChange={(v) => setHf({ ...hf, kind: v })}>
                <option value="crypto">Crypto</option>
                <option value="stock">Stock / ETF</option>
                <option value="option">Option</option>
              </Select></label>
            <label className="field-wrap"><span className="field-label">{hf.kind === "option" ? "Contracts" : "Quantity"}</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={hf.qty}
                     onChange={(e) => setHf({ ...hf, qty: e.target.value })} /></label>
          </div>
          {hf.kind === "option" && (
            <div className="grid grid-cols-2 gap-3">
              <label className="field-wrap col-span-2"><span className="field-label">Expiration</span>
                <input className="field" type="date" enterKeyHint="next" value={hf.expiry}
                       onChange={(e) => setHf({ ...hf, expiry: e.target.value })} /></label>
              <label className="field-wrap"><span className="field-label">Strike</span>
                <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={hf.strike}
                       onChange={(e) => setHf({ ...hf, strike: e.target.value })} /></label>
              <label className="field-wrap"><span className="field-label">Call / put</span>
                <Select className="field" value={hf.right} onChange={(v) => setHf({ ...hf, right: v })}>
                  <option value="C">Call</option>
                  <option value="P">Put</option>
                </Select></label>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="field-wrap"><span className="field-label">{hf.kind === "option" ? "Average premium (optional)" : "Average cost (optional)"}</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={hf.cost_basis}
                     onChange={(e) => setHf({ ...hf, cost_basis: e.target.value })} /></label>
            <label className="field-wrap"><span className="field-label">Held at</span>
              <input className="field" placeholder="Toobit, Fidelity…" autoComplete="off" enterKeyHint="done" value={hf.label}
                     onChange={(e) => setHf({ ...hf, label: e.target.value })} /></label>
          </div>
            </>) : (<>
          <Seg label="Kind of account" value={f.kind} onChange={(kind) => setF({ ...f, kind, category: kind === "asset" ? "cash" : "credit_card" })}
               options={[["asset", "I own it"], ["liability", "I owe it"]]} />
          <div className="grid grid-cols-2 gap-3">
            <label className="field-wrap"><span className="field-label">Account name</span>
              <input className="field" placeholder="Fidelity, Chase…" autoComplete="off" enterKeyHint="next" value={f.name}
                     onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="field-wrap"><span className="field-label">Balance</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="done" value={f.balance}
                     onChange={(e) => setF({ ...f, balance: e.target.value })} /></label>
          </div>
          <div className="grid grid-cols-1 gap-3">
            <label className="field-wrap"><span className="field-label">Category</span>
              <Select className="field" value={f.category} onChange={(v) => setF({ ...f, category: v })}>
                {(f.kind === "asset" ? ASSET_CATS : LIAB_CATS).map((c) => (
                  <option key={c} value={c}>{sentence(c)}</option>
                ))}
              </Select></label>
          </div>
            </>)}
            <SheetActions error={err} submit={mode === "holding" ? "Add holding" : "Add account"} />
          </form>
        </Sheet>
      )}
    </section>
  );
}
