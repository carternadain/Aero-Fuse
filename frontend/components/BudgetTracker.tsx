"use client";

import { useEffect, useRef, useState } from "react";
import Ring from "./Ring";
import { ChevronLeft, ChevronRight, FileUp, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { fmtUsd } from "./NetWorth";
import { fmtCents } from "@/lib/privacy";
import { budgetChanged, onBudgetChanged, toast } from "@/lib/bus";
import {
  ALL_CATS, EXPENSE_CATS, catLabel, curMonth, dayLabel, defaultDayFor, errorText, monthLabel, monthShift,
} from "@/lib/categories";
import ImportStatement, { type ImportResult } from "./ImportStatement";
import SwipeRow, { deferDelete } from "./SwipeRow";
import { askConfirm } from "./DialogHost";
import StatTile, { StatRow } from "./StatTile";
import Skeleton from "./Skeleton";
import Select from "./Select";
import { Empty, MoreButton, Seg, Sheet, SheetActions } from "./ui";

interface Tx {
  id: number;
  date: string;
  category: string;
  amount: number;
  kind: "income" | "expense";
  note: string;
  merchant: string;
  /** the month it counts in (budget_month when set, else the month of its date) */
  month: string;
  budget_month: string | null;
  import_batch: string | null;
  source: string;
}

interface BudgetSummary {
  month: string;
  income: number;
  expenses: number;
  net: number;
  savings_rate: number;
  categories: { category: string; spent: number; limit: number | null }[];
  transactions: Tx[];
  count: number;
  recent_income: { name: string; amount: number; date: string }[];
}

const PIE_COLORS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `var(--color-cat-${n})`); // theme tokens, see globals.css
const FIRST_ROWS = 10;

const isMoved = (t: Tx) => !!t.budget_month && t.budget_month !== t.date.slice(0, 7);
const isPlus = (t: Tx) => t.kind === "income" || t.amount < 0; // income, or a refund (negative spending)

// ── Add ───────────────────────────────────────────────────

type AddKind = "expense" | "income" | "refund";
const ADD_KINDS: { key: AddKind; label: string; hint: string; name: string; placeholder: string; button: string }[] = [
  { key: "expense", label: "Spent", hint: "", name: "Where", placeholder: "Trader Joe's", button: "Add expense" },
  { key: "income", label: "Income", hint: "Paychecks, interest, gifts. Counts as money in.",
    name: "From", placeholder: "Paycheck", button: "Add income" },
  { key: "refund", label: "Refund", hint: "Money back from a store. Lowers spending in that category instead of counting as income.",
    name: "Store", placeholder: "Target", button: "Add refund" },
];

function AddForm({ month, recent, onClose, onAdded }: {
  month: string;
  recent: BudgetSummary["recent_income"];
  onClose: () => void;
  onAdded: (t: Tx, kind: AddKind) => void;
}) {
  const [kind, setKind] = useState<AddKind>("expense");
  const [amount, setAmount] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("food");
  const [date, setDate] = useState(() => defaultDayFor(month));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const k = ADD_KINDS.find((x) => x.key === kind)!;

  useEffect(() => { setDate(defaultDayFor(month)); }, [month]);
  useEffect(() => { amountRef.current?.focus(); }, [kind]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseFloat(amount.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) { setError("Enter an amount above $0."); amountRef.current?.focus(); return; }
    if (!date) { setError("Pick a date."); return; }
    setSaving(true);
    setError(null);
    try {
      const t = await api.post<Tx>("/api/transactions", {
        kind: kind === "income" ? "income" : "expense",
        category: kind === "income" ? "income" : category,
        amount: Math.round(n * 100) / 100, merchant: name.trim(), note: "", date, refund: kind === "refund",
      });
      setAmount("");
      setName("");
      onAdded(t, kind);
    } catch (err) {
      setError(errorText(err, "Couldn't add that. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet title="Add a transaction" onClose={onClose}>
    <form onSubmit={submit} className="sheet-form" noValidate>
      <Seg label="Type" value={kind} onChange={(v) => { setKind(v); setError(null); }} options={ADD_KINDS.map((x) => [x.key, x.label] as const)} />
      {k.hint && <p className="text-note text-dim">{k.hint}</p>}

      {kind === "income" && recent.length > 0 && (
        <div className="flex gap-2 overflow-x-auto -mx-4 px-4 pb-0.5" aria-label="Same as before">
          {recent.map((r) => (
            <button key={r.name} type="button"
                    className="shrink-0 min-h-10 px-3 rounded-full border border-edge2 bg-panel text-note text-txt hover:bg-panel2 focus-visible:outline-2 focus-visible:outline-up"
                    onClick={() => { setName(r.name); setAmount(String(r.amount)); setError(null); }}>
              {r.name} <span className="tabular-nums text-up">{fmtCents(r.amount)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="field-wrap"><span className="field-label">Amount</span>
          <span className="relative">
            <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-dim">$</span>
            <input ref={amountRef} className="field !pl-6 tabular-nums" inputMode="decimal" placeholder="0.00" autoComplete="off"
                   enterKeyHint="next" value={amount} aria-invalid={!!error && !amount}
                   onChange={(e) => setAmount(e.target.value)} />
          </span>
        </label>
        <label className="field-wrap"><span className="field-label">Date</span>
          <input type="date" className="field tabular-nums" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className={`field-wrap ${kind === "income" ? "col-span-2" : ""}`}><span className="field-label">{k.name}</span>
          <input className="field" placeholder={k.placeholder} autoComplete="off" enterKeyHint="done"
                 value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {kind !== "income" && (
          <label className="field-wrap"><span className="field-label">Category</span>
            <Select className="field" value={category} onChange={setCategory}>
              {EXPENSE_CATS.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
            </Select>
          </label>
        )}
      </div>

      <SheetActions error={error} busy={saving} busyLabel="Adding…" submit={k.button} />
    </form>
    </Sheet>
  );
}

// ── Edit one transaction ──────────────────────────────────

function TxEditor({ t, batchSize, onSaved, onCancel, onDelete, onDeleteBatch }: {
  t: Tx;
  batchSize: number;
  onSaved: (moved: string | null) => void;
  onCancel: () => void;
  onDelete: () => void;
  onDeleteBatch: () => void;
}) {
  const ownMonth = t.date.slice(0, 7);
  const [name, setName] = useState(t.merchant);
  const [amount, setAmount] = useState(Math.abs(t.amount).toFixed(2));
  const [date, setDate] = useState(t.date.slice(0, 10));
  const [category, setCategory] = useState(t.category);
  const [countIn, setCountIn] = useState(t.budget_month || "");
  const [remember, setRemember] = useState(!!t.merchant);
  const [existing, setExisting] = useState(false);
  const [wholeImport, setWholeImport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dateMonth = (date || t.date).slice(0, 7);
  const monthOpts = [-1, 0, 1, 2].map((d) => monthShift(dateMonth, d));
  if (countIn && !monthOpts.includes(countIn)) monthOpts.push(countIn);
  const newBm = countIn && countIn !== dateMonth ? countIn : null;
  const oldBm = t.budget_month && t.budget_month !== ownMonth ? t.budget_month : null;
  const monthChanged = newBm !== oldBm;
  const catChanged = category !== t.category;

  const save = async () => {
    const n = parseFloat(amount.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) { setError("Enter an amount above $0."); return; }
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (name.trim() && name.trim() !== t.merchant) body.merchant = name.trim();
      if (Math.abs(n - Math.abs(t.amount)) > 0.001) body.amount = n;
      if (date && date !== t.date.slice(0, 10)) body.date = date;
      if (monthChanged && wholeImport && t.import_batch) {
        await api.post("/api/transactions/bulk", { action: "move", batch: t.import_batch, budget_month: newBm });
      } else if (monthChanged || body.date) {
        body.budget_month = newBm;
      }
      if (catChanged) {
        body.category = category;
        body.remember = remember && !!t.merchant;
        body.apply_to_existing = remember && existing && !!t.merchant;
      }
      const res = await api.patch<{ updated: number }>(`/api/transactions/${t.id}`, body);
      toast(res.updated ? `Updated ${res.updated + 1} transactions` : "Saved");
      onSaved(monthChanged ? (newBm ?? dateMonth) : null);
    } catch (e) {
      setError(errorText(e, "Couldn't save that. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Edit transaction" onClose={onCancel}>
    <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="grid grid-cols-2 gap-3">
        <label className="field-wrap col-span-2"><span className="field-label">Name</span>
          <input className="field" value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} /></label>
        <label className="field-wrap"><span className="field-label">{isPlus(t) ? (t.kind === "income" ? "Amount in" : "Refund") : "Amount"}</span>
          <span className="relative">
            <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-dim">$</span>
            <input className="field !pl-6 tabular-nums" inputMode="decimal" value={amount}
                   onChange={(e) => setAmount(e.target.value)} />
          </span></label>
        <label className="field-wrap"><span className="field-label">Date</span>
          <input type="date" className="field tabular-nums" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field-wrap"><span className="field-label">Category</span>
          <Select className="field" value={category} onChange={setCategory}>
            {ALL_CATS.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
          </Select></label>
        <label className="field-wrap"><span className="field-label">Counts in</span>
          <Select className="field" value={countIn && countIn !== dateMonth ? countIn : ""}
                  onChange={setCountIn}>
            {monthOpts.map((m) => (
              <option key={m} value={m === dateMonth ? "" : m}>{monthLabel(m)}</option>
            ))}
          </Select></label>
      </div>
      {monthChanged && t.import_batch && batchSize > 1 && (
        <label className="flex items-center gap-3 min-h-10 text-body text-txt cursor-pointer">
          <input type="checkbox" className="h-5 w-5 accent-up shrink-0" checked={wholeImport}
                 onChange={(e) => setWholeImport(e.target.checked)} />
          Move everything from this import
        </label>
      )}
      {catChanged && t.merchant && (
        <>
          <label className="flex items-center gap-3 min-h-10 text-body text-txt cursor-pointer">
            <input type="checkbox" className="h-5 w-5 accent-up shrink-0" checked={remember}
                   onChange={(e) => setRemember(e.target.checked)} />
            <span className="min-w-0">Always file {t.merchant} as {catLabel(category)}</span>
          </label>
          {remember && (
            <label className="flex items-center gap-3 min-h-10 text-body text-txt cursor-pointer">
              <input type="checkbox" className="h-5 w-5 accent-up shrink-0" checked={existing}
                     onChange={(e) => setExisting(e.target.checked)} />
              Change past ones too
            </label>
          )}
        </>
      )}
      <SheetActions error={error} busy={busy} submit="Save changes" del={{ label: "Delete", run: onDelete }} />
      {t.import_batch && batchSize > 1 && (
        <button type="button" className="w-full min-h-10 !mt-2 text-body font-semibold text-dim hover:text-txt rounded-lg focus-visible:outline-2 focus-visible:outline-cyan"
                onClick={onDeleteBatch}>
          Delete all {batchSize} from this import
        </button>
      )}
    </form>
    </Sheet>
  );
}

// ── Panel ─────────────────────────────────────────────────

export default function BudgetTracker() {
  const [sliceKey, setSliceKey] = useState<string | null>(null);
  const [month, setMonth] = useState(curMonth);
  const [sum, setSum] = useState<BudgetSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [hidden, setHidden] = useState<number[]>([]); // deleted, waiting out the Undo window
  const [manage, setManage] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [failed, setFailed] = useState(false);
  const self = useRef(0); // budgetChanged events we sent ourselves (already refreshed)
  const monthRef = useRef(month);
  monthRef.current = month;

  const refresh = () =>
    api.get<BudgetSummary>(`/api/budget/summary?month=${monthRef.current}`)
      .then((s) => { if (s.month === monthRef.current) { setSum(s); setFailed(false); } }).catch(() => setFailed(true));
  // Anything that changes transactions also tells the other budget panels.
  const changed = () => { self.current++; budgetChanged(); return refresh(); };

  useEffect(() => { setEditId(null); setManage(false); setShowAll(false); refresh(); }, [month]);
  useEffect(() => onBudgetChanged(() => {
    if (self.current > 0) { self.current--; return; }
    refresh();
  }), []);

  const view = (m: string) => { if (m !== monthRef.current) setMonth(m); };

  const onAdded = (t: Tx, kind: AddKind) => {
    setAdding(false);
    const what = kind === "income" ? "Income" : kind === "refund" ? "Refund" : "Expense";
    if (t.month !== month) {
      toast(`${what} added to ${monthLabel(t.month)}`, { label: "View", run: () => view(t.month) });
    } else toast(`${what} added`);
    changed();
  };

  const onImported = (r: ImportResult) => {
    const dup = r.duplicates ? ` (${r.duplicates} already there)` : "";
    view(r.month);
    changed();
    if (!r.inserted) { toast(`Nothing new to add${dup}`); return; }
    const msg = `Added ${r.inserted} to ${monthLabel(r.month)}${dup}`;
    if (!r.batch) { toast(msg); return; }
    const batch = r.batch;
    toast(msg, {
      label: "Undo",
      run: () => api.post("/api/transactions/bulk", { action: "delete", batch })
        .then(() => { toast("Import undone"); changed(); })
        .catch(() => toast("Couldn't undo that import.")),
    });
  };

  const remove = (t: Tx) => {
    setEditId(null);
    deferDelete({
      message: `Deleted ${t.merchant}`,
      hide: () => setHidden((h) => [...h, t.id]),
      restore: () => setHidden((h) => h.filter((i) => i !== t.id)),
      // refresh first, so the row doesn't flash back before the new list arrives
      commit: () => api.del(`/api/transactions/${t.id}`).then(changed)
        .then(() => setHidden((h) => h.filter((i) => i !== t.id))),
    });
  };

  const bulk = async (body: Record<string, unknown>, done: (n: number) => void) => {
    try {
      const r = await api.post<{ deleted?: number; moved?: number }>("/api/transactions/bulk", body);
      done(r.deleted ?? r.moved ?? 0);
      setManage(false);
      setEditId(null);
      changed();
    } catch (e) {
      toast(errorText(e, "Couldn't do that. Please try again."));
    }
  };

  const deleteAll = async () => {
    const n = sum?.count ?? 0;
    if (!n || !(await askConfirm(`Delete all ${n} transactions counted in ${monthLabel(month, { long: true })}? This can't be undone.`))) return;
    bulk({ action: "delete", month }, (k) => toast(`Deleted ${k} transaction${k === 1 ? "" : "s"}`));
  };

  const deleteBatch = async (t: Tx) => {
    if (!t.import_batch || !(await askConfirm("Delete every transaction from this import? This can't be undone."))) return;
    bulk({ action: "delete", batch: t.import_batch }, (k) => toast(`Deleted ${k} transaction${k === 1 ? "" : "s"}`));
  };

  const moveAll = () => {
    const target = moveTo || monthShift(month, 1);
    const toDates = target === "dates";
    bulk({ action: "move", month, budget_month: toDates ? null : target }, (k) => {
      if (toDates) toast(`${k} transaction${k === 1 ? "" : "s"} back to their purchase months`);
      else toast(`Moved ${k} to ${monthLabel(target)}`, { label: "View", run: () => view(target) });
    });
  };

  const editing = (sum?.transactions ?? []).find((t) => t.id === editId);
  const txs = (sum?.transactions ?? []).filter((t) => !hidden.includes(t.id));
  const shownTxs = showAll ? txs : txs.slice(0, FIRST_ROWS);
  const batchSizes = new Map<string, number>();
  for (const t of txs) if (t.import_batch) batchSizes.set(t.import_batch, (batchSizes.get(t.import_batch) ?? 0) + 1);
  const anyMoved = txs.some(isMoved);
  // Biggest first. The color is set before sorting, so a category keeps it as the order changes.
  const spentCats = (sum?.categories ?? []).map((c, i) => ({ ...c, color: PIE_COLORS[i % PIE_COLORS.length] }))
    .filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);
  const pieData = spentCats.map((c) => ({ name: catLabel(c.category), value: c.spent, color: c.color }));
  const pieTotal = pieData.reduce((t, d) => t + d.value, 0);
  const slice = pieData.find((d) => d.name === sliceKey) ?? null;
  const income = sum?.income ?? 0;

  return (
    <section className="panel flex flex-col">
      <div className="panel-head">
        <div className="flex items-center gap-0.5">
          <button className="btn btn-icon" aria-label="Previous month"
                  onClick={() => setMonth(monthShift(month, -1))}>
            <ChevronLeft size={14} />
          </button>
          <span className="min-w-[4.5rem] text-center text-body font-semibold text-txt tabular-nums" aria-live="polite">{monthLabel(month)}</span>
          <button className="btn btn-icon" aria-label="Next month"
                  onClick={() => setMonth(monthShift(month, 1))}>
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button className="btn" onClick={() => setImporting(true)}>
            <FileUp size={14} aria-hidden /><span className="max-[400px]:sr-only">Import</span>
          </button>
          <button className="btn btn-primary btn-icon" onClick={() => setAdding(true)} aria-label="Add a transaction"><Plus size={16} /></button>
        </div>
      </div>

      {/* Month verdict */}
      <StatRow>
        <StatTile label="In" value={sum ? fmtUsd(income) : "—"} />
        <StatTile label="Out" value={sum ? fmtUsd(sum.expenses) : "—"} />
        <StatTile label="Left over" value={sum ? fmtUsd(sum.net) : "—"} tone={!sum ? undefined : sum.net < 0 ? "down" : "up"} />
        <StatTile label="Saved" value={income > 0 ? `${sum?.savings_rate ?? 0}%` : "—"}
                  tone={income > 0 && (sum?.savings_rate ?? 0) < 0 ? "down" : undefined} />
      </StatRow>

      {pieData.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4">
          <div className="w-[190px] h-[190px] mx-auto">
            <Ring items={pieData.map((d) => ({ key: d.name, v: d.value, color: d.color }))}
                  active={slice?.name ?? null} onHover={setSliceKey} onPick={(k) => setSliceKey(sliceKey === k ? null : k)}>
              <span className="text-note text-dim max-w-full truncate">{slice ? slice.name : "Spent"}</span>
              <span className="font-display text-[22px] leading-tight text-txt tabular-nums">{fmtUsd(slice ? slice.value : pieTotal)}</span>
              {slice && <span className="text-note text-dim tabular-nums">{((slice.value / pieTotal) * 100).toFixed(0)}%</span>}
            </Ring>
          </div>

          {/* Spent per category, colored like the ring */}
          <ul className="space-y-1 min-w-0 self-center">
            {spentCats.map((c) => {
              const over = c.limit !== null && c.spent > c.limit;
              return (
                <li key={c.category} className="flex items-center gap-2 text-body min-w-0 min-h-7">
                  <span className="h-2 w-2 rounded-full shrink-0" aria-hidden
                        style={{ background: c.color }} />
                  <span className="min-w-0 flex-1 truncate text-txt">{catLabel(c.category)}</span>
                  {over && <span className="shrink-0 text-caption text-down font-bold">Over</span>}
                  <span className={`shrink-0 tabular-nums ${over ? "text-down font-bold" : "text-dim"}`}>{fmtUsd(c.spent)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Transactions */}
      <div className="flex items-center justify-between gap-2 pl-4 pr-1 min-h-12 border-t border-edge">
        <h2 className="text-body font-semibold text-txt">
          Transactions {sum && <span className="text-faint font-normal tabular-nums">{txs.length}</span>}
        </h2>
        {txs.length > 0 && (
          <button className="min-h-10 px-3 text-body font-semibold text-up rounded focus-visible:outline-2 focus-visible:outline-up"
                  onClick={() => { setManage(true); setEditId(null); }}>
            Move all
          </button>
        )}
      </div>

      {!sum && failed && <Empty retry={() => { setFailed(false); refresh(); }}>Couldn&apos;t load your spending.</Empty>}
      {!sum && !failed && <div className="px-4 pb-4 space-y-3" role="status" aria-label="Loading transactions">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div>}

      {sum && txs.length === 0 && (
        <Empty action={{ label: "Add a transaction", onClick: () => setAdding(true) }}>
          Nothing in {monthLabel(month, { long: true })} yet. Add one, or import a statement or screenshots.
        </Empty>
      )}

      <ul aria-label="Transactions">
        {shownTxs.map((t) => {
          const plus = isPlus(t);
          const sub = [catLabel(t.kind === "income" ? "income" : t.category) + (t.kind === "expense" && t.amount < 0 ? " refund" : ""),
                       dayLabel(t.date)];
          return (
            <li key={t.id} className="border-t border-edge">
              <SwipeRow label={`Delete ${t.merchant}`} onDelete={() => remove(t)}
                        className="flex items-center hover:bg-panel2">
                <button className="flex-1 min-w-0 flex items-center gap-3 pl-4 pr-4 py-2 min-h-[56px] text-left
                                   focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-up"
                        onClick={() => setEditId(t.id)} aria-label={`Edit ${t.merchant || "transaction"}, ${fmtCents(Math.abs(t.amount))}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-txt truncate">{t.merchant || "—"}</span>
                    <span className="block text-note text-dim truncate tabular-nums">
                      {sub.join(" · ")}
                      {isMoved(t) && <span className="text-cyan"> · counted in {monthLabel(t.month, { bare: true })}</span>}
                    </span>
                  </span>
                  <span className={`shrink-0 text-body font-semibold tabular-nums ${plus ? "text-up" : "text-txt"}`}>
                    {plus ? "+" : ""}{fmtCents(Math.abs(t.amount))}
                  </span>
                </button>
              </SwipeRow>
            </li>
          );
        })}
      </ul>
      {txs.length > FIRST_ROWS && <MoreButton open={showAll} more={`Show all ${txs.length}`} onClick={() => setShowAll(!showAll)} />}

      {editing && (
        <TxEditor key={editing.id} t={editing} batchSize={editing.import_batch ? batchSizes.get(editing.import_batch) ?? 1 : 0}
                  onCancel={() => setEditId(null)}
                  onSaved={(moved) => {
                    setEditId(null);
                    changed();
                    if (moved && moved !== month) toast(`Now counted in ${monthLabel(moved)}`, { label: "View", run: () => view(moved) });
                  }}
                  onDelete={() => remove(editing)}
                  onDeleteBatch={() => deleteBatch(editing)} />
      )}
      {manage && txs.length > 0 && (
        <Sheet title={`All ${txs.length} in ${monthLabel(month, { long: true })}`} onClose={() => setManage(false)}>
          <form className="sheet-form" onSubmit={(e) => { e.preventDefault(); moveAll(); }}>
            <p className="text-body text-dim leading-snug">Count them in another month, for a card bill you pay later. Purchase dates stay the same.</p>
            <label className="field-wrap"><span className="field-label">Count them in</span>
              <Select className="field" value={moveTo || monthShift(month, 1)} onChange={setMoveTo}>
                <option value={monthShift(month, -1)}>{monthLabel(monthShift(month, -1))}</option>
                <option value={monthShift(month, 1)}>{monthLabel(monthShift(month, 1))}</option>
                <option value={monthShift(month, 2)}>{monthLabel(monthShift(month, 2))}</option>
                {anyMoved && <option value="dates">Their purchase months</option>}
              </Select>
            </label>
            <SheetActions submit="Move them" del={{ label: `Delete all ${txs.length}`, run: deleteAll }} />
          </form>
        </Sheet>
      )}
      {adding && <AddForm month={month} recent={sum?.recent_income ?? []} onClose={() => setAdding(false)} onAdded={onAdded} />}
      {importing && <ImportStatement onClose={() => setImporting(false)} onDone={onImported} />}
    </section>
  );
}
