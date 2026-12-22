"use client";

// Update one account from a list: Claude's answer (it can read linked brokerages in a chat) or a
// table copied from a brokerage. Shows every change first, including what the list no longer has.

import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ClipboardPaste, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { haptic, toast } from "@/lib/bus";
import { CRYPTO, HOLDINGS_REQUEST, guessAccount, parseList, planImport, type Held } from "@/lib/holdingsPaste";

interface Row extends Held { display: string }
const NEW = "__new";
const trim = (n: number, dp = 6) => String(+n.toFixed(dp));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export default function HoldingsImport({ rows, onPending, onSaving, onDone }: {
  rows: Row[]; onPending: (n: number) => void; onSaving: (b: boolean) => void; onDone: (msg: string) => void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);   // null = our guess
  const [name, setName] = useState("");
  const [choice, setChoice] = useState<Record<number, boolean>>({}); // remove this missing holding?
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const list = useMemo(() => parseList(text), [text]);
  const guess = useMemo(() => guessAccount(list, rows), [list, rows]);
  const labels = useMemo(() => [...new Set([...rows.map((h) => h.label), guess])].sort(), [rows, guess]);
  const account = picked === NEW ? name.trim() : picked ?? guess;
  const { rows: plan, missing } = useMemo(() => planImport(list, rows, account), [list, rows, account]);

  // Only a list that states its length, and has every line, can tell us that something was sold.
  // Crypto stays unless you say so: a brokerage link may leave it out.
  const cut = list.expected != null && list.expected !== list.rows.length;
  const complete = list.expected != null && !cut;
  const gone = (h: Row) => choice[h.id] ?? (complete && h.kind === "stock");
  const removing = missing.filter(gone);
  const todo = plan.filter((x) => x.status === "new" || x.status === "update");
  const count = list.rows.length ? todo.length + removing.length : 0;
  const needsName = picked === NEW && !name.trim();

  useEffect(() => { onPending(count); }, [count, onPending]);
  const change = (t: string) => { setText(t); setPicked(null); setChoice({}); setErr(null); };

  const copyRequest = () => {
    haptic();
    navigator.clipboard?.writeText(HOLDINGS_REQUEST)
      .then(() => toast("Request copied. Paste it in Claude."))
      .catch(() => setErr("Couldn't copy the request. Allow clipboard access for this site and try again."));
  };
  const paste = async () => {
    haptic();
    try { change(await navigator.clipboard.readText()); }
    catch { setErr("This browser didn't let Aero read the clipboard. Tap the box below and paste there."); }
  };

  const save = async () => {
    setSaving(true); onSaving(true); setErr(null);
    try {
      await api.post("/api/holdings/import", {
        label: account,
        rows: todo.map(({ p, h, cost }) => ({ id: h?.id ?? null, symbol: p.symbol, qty: p.qty, cost_basis: cost,
                                              kind: h?.kind ?? p.kind ?? (CRYPTO.has(p.symbol) ? "crypto" : "stock") })),
        remove: removing.map((h) => h.id),
      });
      onSaving(false);
      onDone(`Saved. ${plural(todo.length, "holding")} updated${removing.length ? `, ${removing.length} removed` : ""}.`);
    } catch (e) {
      const stale = e instanceof Error && e.message.startsWith("409");
      setErr(stale ? "Your holdings changed while this was open, so nothing was saved. Close this and paste the list again."
                   : "Couldn't save, so nothing was changed. Try again in a moment.");
      setSaving(false); onSaving(false);
    }
  };

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
        <ol className="rounded-2xl border border-edge divide-y divide-edge">
          <li className="p-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex-1 basis-52 text-[13.5px] text-txt leading-snug">Ask Claude for your Robinhood holdings
              <span className="block text-[12px] text-dim">Copies the request and opens a chat. Paste it there and send.</span>
            </span>
            <a href="https://claude.ai/new" target="_blank" rel="noopener noreferrer" onClick={copyRequest} className="btn !min-h-10 max-sm:w-full">
              Copy and open Claude<ArrowUpRight size={14} aria-hidden />
            </a>
          </li>
          <li className="p-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex-1 basis-52 text-[13.5px] text-txt leading-snug">Bring the answer back
              <span className="block text-[12px] text-dim">Copy Claude&apos;s list, then paste it here to see what changed.</span>
            </span>
            <button type="button" onClick={paste} className="btn !min-h-10 max-sm:w-full"><ClipboardPaste size={14} aria-hidden />Paste the list</button>
          </li>
        </ol>
        {err && <p role="alert" className="text-[13px] text-down px-1">{err}</p>}

        {list.rows.length > 0 && (
          <>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-40">
                <span className="block mb-1 text-[11.5px] text-dim">Account to update</span>
                <select className="field" value={picked ?? guess} onChange={(e) => { setPicked(e.target.value); setChoice({}); }}>
                  {labels.map((l) => <option key={l} value={l}>{l || "Other holdings"}</option>)}
                  <option value={NEW}>A new account…</option>
                </select>
              </label>
              {picked === NEW && (
                <label className="flex-1 min-w-40">
                  <span className="block mb-1 text-[11.5px] text-dim">Its name</span>
                  <input autoFocus className="field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Robinhood" />
                </label>
              )}
            </div>
            {cut && (
              <p className="text-[13px] text-warn px-1">
                Claude said {plural(list.expected!, "position")}, but {list.rows.length} came through. Copy the whole block again, or carry on without removing anything.
              </p>
            )}
            <ul aria-label="What will change" className="rounded-2xl border border-edge divide-y divide-edge overflow-hidden">
              {plan.map(({ p, h, cost, costOdd, elsewhere, status }) => {
                const newCost = cost != null && Math.abs(cost - (h?.cost_basis ?? -1)) > 1e-9;
                return (
                  <li key={p.symbol} className="flex items-center gap-2 px-3 min-h-11 py-1.5 text-[13.5px]">
                    <span className="font-bold text-txt w-16 shrink-0 truncate">{p.symbol}</span>
                    <span className="flex-1 min-w-0 tabular-nums text-dim">
                      {h && Math.abs(h.qty - p.qty) > 1e-9 ? `${trim(h.qty)} to ${trim(p.qty)}` : trim(p.qty)}
                      {newCost && (h?.cost_basis != null ? `, cost $${trim(h.cost_basis, 2)} to $${trim(cost, 2)}` : ` at $${trim(cost, 2)}`)}
                      {costOdd && <span className="block text-[12px] text-warn">That cost looks like a total, so yours is kept.</span>}
                      {status === "new" && elsewhere != null && <span className="block text-[12px] text-dim">You also hold it in {elsewhere}.</span>}
                    </span>
                    <span className={`shrink-0 text-[12px] font-semibold ${status === "new" || status === "update" ? "text-up" : status === "same" ? "text-dim" : "text-warn"}`}>
                      {{ new: "New", update: "Update", same: "No change", twice: "Listed twice here, skipped", zero: "Zero, skipped" }[status]}
                    </span>
                  </li>
                );
              })}
            </ul>
            {missing.length > 0 && (
              <section aria-labelledby="gone-title" className="rounded-2xl border border-edge overflow-hidden">
                <h3 id="gone-title" className="px-3 py-2 bg-panel2 text-[12px] font-bold text-dim">Not in the list. Tick the ones you sold.</h3>
                <ul className="divide-y divide-edge">
                  {missing.map((h) => (
                    <li key={h.id}>
                      <label className="flex items-center gap-3 px-3 min-h-11 text-[13.5px] cursor-pointer">
                        <input type="checkbox" className="w-[18px] h-[18px] accent-(--color-down)" checked={gone(h)}
                               onChange={(e) => setChoice((c) => ({ ...c, [h.id]: e.target.checked }))} />
                        <span className="font-bold text-txt">{h.display}</span>
                        <span className="flex-1 tabular-nums text-dim">{trim(h.qty)}</span>
                        <span className={`text-[12px] font-semibold ${gone(h) ? "text-down" : "text-dim"}`}>{gone(h) ? "Remove" : "Keep"}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        <label className="block">
          <span className="block mb-1.5 text-[12.5px] text-dim">Or paste any list here: symbol, amount, then average cost if you have it</span>
          <textarea className={`field tabular-nums !py-2.5 ${list.rows.length ? "min-h-20" : "min-h-28"}`} value={text} onChange={(e) => change(e.target.value)}
                    placeholder={"AAPL 25 150.20\nVOO 42\nBTC 0.12 61000"} spellCheck={false} autoCapitalize="characters" />
        </label>
        {text.trim() !== "" && list.rows.length === 0 && <p className="text-[13px] text-warn px-1">There are no positions in that. Each line needs a symbol and an amount.</p>}
      </div>

      <div className="border-t border-edge p-3 pb-[max(12px,env(safe-area-inset-bottom))] flex items-center gap-3">
        <p className="flex-1 text-[12.5px] text-dim" aria-live="polite">
          {needsName ? "Name the new account first."
            : count ? [todo.length && `${todo.length} to save`, removing.length && `${removing.length} to remove`].filter(Boolean).join(", ")
            : list.rows.length ? "Everything already matches." : "Nothing saves until you tap Save."}
        </p>
        <button type="button" className="btn btn-primary !min-h-11 !px-5 !text-[14px] disabled:opacity-40" disabled={saving || !count || needsName} onClick={save}>
          {saving && <Loader2 size={15} className="animate-spin" aria-hidden />}Save
        </button>
      </div>
    </>
  );
}
