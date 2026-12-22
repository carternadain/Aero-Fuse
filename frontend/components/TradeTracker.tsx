"use client";

import { Fragment, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Droplets, Plus, Trash2, X } from "lucide-react";
import type { Trade } from "@/lib/types";
import { ago, api, fmtPnl, fmtPrice, sentence } from "@/lib/api";
import { askConfirm } from "./DialogHost";

const SOURCES = ["both", "neurowave", "kryptonite", "manual"];

function computeRR(direction: string, entry: number, sl: number, tp1: number): number | null {
  const risk = Math.abs(entry - sl);
  if (!risk) return null;
  const reward = direction === "long" ? tp1 - entry : entry - tp1;
  return Math.round((reward / risk) * 100) / 100;
}

// ── New trade form ──────────────────────────────────────

function TradeForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({
    asset: "SOL", direction: "long", entry: "", sl: "", tp1: "", tp2: "", tp3: "",
    risk_pct: "1", signal_source: "both", liquidity_sweep: true, htf_aligned: true, notes: "",
  });
  const [err, setErr] = useState("");
  const set = (k: string, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));

  const entry = parseFloat(f.entry), sl = parseFloat(f.sl), tp1 = parseFloat(f.tp1);
  const rr = !isNaN(entry) && !isNaN(sl) && !isNaN(tp1) ? computeRR(f.direction, entry, sl, tp1) : null;

  // Auto-fill fib extension TPs from entry + SL (1.618 / 2.618 / 3.618 of risk)
  const autoFib = () => {
    if (isNaN(entry) || isNaN(sl)) return;
    const risk = Math.abs(entry - sl);
    const sign = f.direction === "long" ? 1 : -1;
    const round = (n: number) => String(Math.round(n * 10000) / 10000);
    setF((p) => ({
      ...p,
      tp1: round(entry + sign * risk * 1.618),
      tp2: round(entry + sign * risk * 2.618),
      tp3: round(entry + sign * risk * 3.618),
    }));
  };

  const submit = async () => {
    if (isNaN(entry) || isNaN(sl)) { setErr("Enter an entry and a stop."); return; }
    if (rr !== null && rr < 2) {
      if (!(await askConfirm(`This trade pays ${rr} to 1, below your 2 to 1 minimum. Take it anyway?`, false))) return;
    }
    try {
      await api.post("/api/trades", {
        asset: f.asset, direction: f.direction, entry, sl,
        tp1: f.tp1 ? parseFloat(f.tp1) : null,
        tp2: f.tp2 ? parseFloat(f.tp2) : null,
        tp3: f.tp3 ? parseFloat(f.tp3) : null,
        risk_pct: parseFloat(f.risk_pct) || 1,
        signal_source: f.signal_source,
        liquidity_sweep: f.liquidity_sweep,
        htf_aligned: f.htf_aligned,
        notes: f.notes,
      });
      onDone();
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="sheet-back fixed inset-0 z-50 flex items-center-safe justify-center bg-black/70 p-4 overflow-y-auto" onClick={onCancel}>
      <div className="panel w-full max-w-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h3 className="panel-title">New trade</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <label className="field-wrap"><span className="field-label">Asset</span>
            <input className="field" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="next" value={f.asset} onChange={(e) => set("asset", e.target.value.toUpperCase())} />
          </label>
          <label className="field-wrap"><span className="field-label">Direction</span>
            <select className="field" value={f.direction} onChange={(e) => set("direction", e.target.value)}>
              <option value="long">Long</option><option value="short">Short</option>
            </select>
          </label>
          <label className="field-wrap"><span className="field-label">Source</span>
            <select className="field" value={f.signal_source} onChange={(e) => set("signal_source", e.target.value)}>
              {SOURCES.map((s) => <option key={s} value={s}>{sentence(s)}</option>)}
            </select>
          </label>
          <label className="field-wrap"><span className="field-label">Risk %</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.risk_pct} onChange={(e) => set("risk_pct", e.target.value)} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="field-wrap"><span className="field-label">Entry *</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.entry} onChange={(e) => set("entry", e.target.value)} />
          </label>
          <label className="field-wrap"><span className="field-label">Stop loss *</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.sl} onChange={(e) => set("sl", e.target.value)} />
          </label>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-end">
          <label className="field-wrap"><span className="field-label">Target 1</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.tp1} onChange={(e) => set("tp1", e.target.value)} />
          </label>
          <label className="field-wrap"><span className="field-label">Target 2</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.tp2} onChange={(e) => set("tp2", e.target.value)} />
          </label>
          <label className="field-wrap"><span className="field-label">Target 3</span>
            <input className="field" inputMode="decimal" enterKeyHint="next" value={f.tp3} onChange={(e) => set("tp3", e.target.value)} />
          </label>
          <button className="btn max-sm:self-end" title="Auto-fill fib extensions from entry/SL" onClick={autoFib}>Fib</button>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-note text-dim">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={f.liquidity_sweep} onChange={(e) => set("liquidity_sweep", e.target.checked)} />
            Liquidity sweep
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={f.htf_aligned} onChange={(e) => set("htf_aligned", e.target.checked)} />
            Higher timeframe agrees
          </label>
          {rr !== null && (
            <span className={`ml-auto font-bold ${rr >= 2 ? "text-up" : "text-down"}`}>{rr} to 1</span>
          )}
        </div>
        <label className="field-wrap"><span className="field-label">Notes</span>
          <textarea className="field" rows={2} autoComplete="off" enterKeyHint="done" placeholder="Setup description" value={f.notes} onChange={(e) => set("notes", e.target.value)} />
        </label>
        {err && <p className="text-caption text-down">{err}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" onClick={submit}>Log trade</button>
        </div>
      </div>
    </div>
  );
}

// ── Close / partial dialog ──────────────────────────────

function CloseDialog({ trade, onDone, onCancel }: { trade: Trade; onDone: () => void; onCancel: () => void }) {
  const [mode, setMode] = useState<"close" | "partial">("close");
  const [price, setPrice] = useState("");
  const [pct, setPct] = useState("50");
  const [level, setLevel] = useState("TP1");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState("");

  const submit = async () => {
    const p = parseFloat(price);
    if (isNaN(p)) { setErr("Enter a price."); return; }
    try {
      if (mode === "close") {
        await api.post(`/api/trades/${trade.id}/close`, { exit_price: p, notes });
      } else {
        await api.post(`/api/trades/${trade.id}/partial`, { pct: parseFloat(pct) || 50, price: p, level });
      }
      onDone();
    } catch (e) { setErr(String(e)); }
  };

  return (
    <div className="sheet-back fixed inset-0 z-50 flex items-center-safe justify-center bg-black/70 p-4 overflow-y-auto" onClick={onCancel}>
      <div className="panel w-full max-w-sm p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h3 className="panel-title">#{trade.id} {trade.asset} {trade.direction}</h3>
        <div className="flex gap-2">
          <button className={`btn flex-1 ${mode === "close" ? "btn-primary" : ""}`} onClick={() => setMode("close")}>Full close</button>
          <button className={`btn flex-1 ${mode === "partial" ? "btn-primary" : ""}`} onClick={() => setMode("partial")}>Partial</button>
        </div>
        <label className="field-wrap"><span className="field-label">Exit price *</span>
          <input className="field" inputMode="decimal" enterKeyHint="next" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
        {mode === "partial" && (
          <div className="grid grid-cols-2 gap-2">
            <label className="field-wrap"><span className="field-label">% closed</span>
              <input className="field" inputMode="decimal" enterKeyHint="done" value={pct} onChange={(e) => setPct(e.target.value)} />
            </label>
            <label className="field-wrap"><span className="field-label">Level</span>
              <select className="field" value={level} onChange={(e) => setLevel(e.target.value)}>
                {["TP1", "TP2", "TP3", "manual"].map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
          </div>
        )}
        {mode === "close" && (
          <label className="field-wrap"><span className="field-label">Notes</span>
            <input className="field" autoComplete="off" enterKeyHint="go" placeholder="Optional" value={notes} onChange={(e) => setNotes(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
          </label>
        )}
        {err && <p className="text-caption text-down">{err}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" onClick={submit}>{mode === "close" ? "Close trade" : "Log partial"}</button>
        </div>
      </div>
    </div>
  );
}

// ── What a row opens to ─────────────────────────────────

function Details({ t, onClose, onDelete }: { t: Trade; onClose: () => void; onDelete: () => void }) {
  const facts: [string, string][] = [
    ["Stop", fmtPrice(t.sl)], ["Target 1", fmtPrice(t.tp1)], ["Target 2", fmtPrice(t.tp2)], ["Target 3", fmtPrice(t.tp3)],
    ["Risk", `${t.risk_pct}%`], ["Trend agrees", t.htf_aligned ? "Yes" : "No"], ["Opened", ago(t.opened_at)],
    ...(t.exit_price != null ? [["Exit", fmtPrice(t.exit_price)] as [string, string]] : []),
  ];
  return (
    <div className="bg-panel2/50 px-4 py-3 space-y-3 text-note">
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
        {facts.filter(([, v]) => v !== "—").map(([k, v]) => (
          <div key={k}><dt className="text-faint">{k}</dt><dd className="text-body text-txt tabular-nums">{v}</dd></div>
        ))}
      </dl>
      {t.partials.length > 0 && (
        <p className="text-dim">Took off {t.partials.map((p) => `${p.pct}% at ${fmtPrice(p.price)}${p.level ? ` (${p.level})` : ""}`).join(", ")}.</p>
      )}
      {t.notes && <p className="text-dim">{t.notes}</p>}
      <div className="sm:hidden flex gap-2">
        {t.status !== "closed" && <button className="btn" onClick={onClose}><X size={14} />Close trade</button>}
        <button className="btn hover:!text-down hover:!border-down" onClick={onDelete}><Trash2 size={14} />Delete</button>
      </div>
    </div>
  );
}

// ── Main tracker ────────────────────────────────────────

export default function TradeTracker({ trades, onChanged }: { trades: Trade[]; onChanged: () => void }) {
  const [showForm, setShowForm] = useState(false);
  const [closing, setClosing] = useState<Trade | null>(null);
  const [filter, setFilter] = useState({ status: "", asset: "", source: "" });
  const [expanded, setExpanded] = useState<number | null>(null);

  const assets = useMemo(() => [...new Set(trades.map((t) => t.asset))], [trades]);

  const filtered = trades.filter(
    (t) =>
      (!filter.status || (filter.status === "open" ? t.status !== "closed" : t.status === "closed")) &&
      (!filter.asset || t.asset === filter.asset) &&
      (!filter.source || t.signal_source === filter.source)
  );

  const del = async (id: number) => {
    if (!(await askConfirm(`Delete trade #${id}? This can't be undone.`))) return;
    await api.del(`/api/trades/${id}`);
    onChanged();
  };

  return (
    <section className="panel flex flex-col sm:max-h-[640px]">
      <div className="panel-head">
        <div className="flex items-center gap-2 w-full sm:justify-end">
          <select aria-label="Filter by status" className="field !w-auto max-sm:flex-1 min-w-0 !py-1" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">All trades</option><option value="open">Open</option><option value="closed">Closed</option>
          </select>
          <select aria-label="Filter by asset" className="field !w-auto max-sm:flex-1 min-w-0 !py-1" value={filter.asset} onChange={(e) => setFilter({ ...filter, asset: e.target.value })}>
            <option value="">All assets</option>
            {assets.map((a) => <option key={a}>{a}</option>)}
          </select>
          <select aria-label="Filter by signal source" className="field !w-auto !py-1 hidden sm:block" value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })}>
            <option value="">All sources</option>
            {SOURCES.map((s) => <option key={s} value={s}>{sentence(s)}</option>)}
          </select>
          <button className="btn btn-primary shrink-0 sm:ml-auto sm:order-first sm:!mr-auto sm:!ml-0" onClick={() => setShowForm(true)}>
            <Plus size={14} strokeWidth={2.6} />Log<span className="max-sm:sr-only"> trade</span>
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="px-4 py-8 text-center text-body text-dim">{trades.length ? "No trades match these filters." : "No trades yet. Log one, or let a signal open it."}</p>
      ) : (
      <>
      {/* Phones: two-line rows that open for the details */}
      <ul className="sm:hidden divide-y divide-edge">
        {filtered.map((t) => (
          <li key={t.id}>
            <button aria-expanded={expanded === t.id} onClick={() => setExpanded(expanded === t.id ? null : t.id)}
                    className="w-full min-h-[64px] flex items-center gap-3 px-4 py-2.5 text-left active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
              <span className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${t.direction === "long" ? "bg-up/15 text-up" : "bg-down/15 text-down"}`}>
                {t.direction === "long" ? <ArrowUpRight size={18} aria-hidden /> : <ArrowDownRight size={18} aria-hidden />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-head font-semibold text-txt">{t.asset} <span className="font-normal text-dim">{t.direction}</span></span>
                <span className="block text-note text-dim tabular-nums truncate">In at {fmtPrice(t.entry)}{t.rr != null && ` · ${t.rr} to 1`}</span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                <span className={`block text-head font-semibold ${(t.pnl_pct ?? 0) > 0 ? "text-up" : (t.pnl_pct ?? 0) < 0 ? "text-down" : "text-dim"}`}>
                  {t.pnl_pct != null ? fmtPnl(t.pnl_pct) : sentence(t.status)}
                </span>
                <span className="block text-note text-dim">{t.pnl_pct != null ? sentence(t.status) : ago(t.opened_at)}</span>
              </span>
            </button>
            {expanded === t.id && <Details t={t} onClose={() => setClosing(t)} onDelete={() => del(t.id)} />}
          </li>
        ))}
      </ul>
      <div className="hidden sm:block overflow-auto">
        <table className="w-full text-note">
          <thead className="sticky top-0 bg-panel2 text-caption text-dim">
            <tr>
              <th className="px-3 py-2.5 text-left hidden sm:table-cell">#</th>
              <th className="px-3 py-2.5 text-left">Asset</th>
              <th className="px-3 py-2.5 text-left">Side</th>
              <th className="px-3 py-2.5 text-right">Entry</th>
              <th className="px-3 py-2.5 text-right hidden md:table-cell">Stop</th>
              <th className="px-3 py-2.5 text-right hidden md:table-cell">Target</th>
              <th className="px-3 py-2.5 text-right">Reward</th>
              <th className="px-3 py-2.5 text-left hidden sm:table-cell">Source</th>
              <th className="px-3 py-2.5 text-right">P&L</th>
              <th className="px-3 py-2.5 text-left">Status</th>
              <th className="px-3 py-2.5 hidden sm:table-cell"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((t) => (
              <Fragment key={t.id}>
                <tr
                  className="border-t border-edge hover:bg-panel2 cursor-pointer"
                  onClick={() => setExpanded(expanded === t.id ? null : t.id)}
                >
                  <td className="px-3 py-2.5 text-faint hidden sm:table-cell">{t.id}</td>
                  <td className="px-3 py-2.5 font-semibold text-txt">{t.asset}</td>
                  <td className={`px-3 py-2.5 font-bold ${t.direction === "long" ? "text-up" : "text-down"}`}>
                    <span className="inline-flex items-center gap-0.5">
                      {t.direction === "long"
                        ? <ArrowUpRight size={13} strokeWidth={2.5} />
                        : <ArrowDownRight size={13} strokeWidth={2.5} />}
                      {t.direction === "long" ? "Long" : "Short"}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{fmtPrice(t.entry)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-dim hidden md:table-cell">{fmtPrice(t.sl)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-dim hidden md:table-cell">{fmtPrice(t.tp1)}</td>
                  <td className={`px-3 py-2.5 text-right tabular-nums ${t.rr != null && t.rr >= 2 ? "text-txt" : "text-amber"}`}>
                    {t.rr != null ? `${t.rr} to 1` : "—"}
                  </td>
                  <td className="px-3 py-2.5 hidden sm:table-cell">
                    <span className={`inline-flex items-center gap-1 ${"text-dim"}`}>
                      {sentence(t.signal_source)}
                      {t.liquidity_sweep ? <Droplets size={11} className="text-cyan" /> : null}
                    </span>
                  </td>
                  <td className={`px-3 py-2.5 text-right font-bold tabular-nums ${
                    (t.pnl_pct ?? 0) > 0 ? "text-up" : (t.pnl_pct ?? 0) < 0 ? "text-down" : "text-dim"
                  }`}>
                    {fmtPnl(t.pnl_pct)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={
                      t.status === "open" ? "text-cyan" : t.status === "partial" ? "text-amber" : "text-dim"
                    }>
                      {sentence(t.status)}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap hidden sm:table-cell" onClick={(e) => e.stopPropagation()}>
                    {t.status !== "closed" && (
                      <button className="btn !py-1 !px-2 mr-1" title="Close or take some off" aria-label={`Close ${t.asset} trade`} onClick={() => setClosing(t)}>
                        <X size={14} />
                      </button>
                    )}
                    <button className="btn !py-1 !px-2 hover:!text-down hover:!border-down" title="Delete" aria-label={`Delete ${t.asset} trade`} onClick={() => del(t.id)}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
                {expanded === t.id && (
                  <tr className="border-t border-edge"><td colSpan={11} className="p-0"><Details t={t} onClose={() => setClosing(t)} onDelete={() => del(t.id)} /></td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      </>
      )}

      {showForm && <TradeForm onDone={() => { setShowForm(false); onChanged(); }} onCancel={() => setShowForm(false)} />}
      {closing && <CloseDialog trade={closing} onDone={() => { setClosing(null); onChanged(); }} onCancel={() => setClosing(null)} />}
    </section>
  );
}
