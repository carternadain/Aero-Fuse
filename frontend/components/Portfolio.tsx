"use client";

import { useState } from "react";
import { Briefcase, Plus } from "lucide-react";
import type { Position } from "@/lib/types";
import { api, fmtPct, fmtPrice } from "@/lib/api";
import { askText } from "./DialogHost";
import SwipeRow, { deferDelete } from "./SwipeRow";
import { fmtQty, isHidden, MASK } from "@/lib/privacy";

function pnl(p: Position, livePrice?: number): { pct: number | null; usd: number | null } {
  const mark = p.kind === "crypto" && livePrice ? livePrice : p.current;
  if (mark == null) return { pct: null, usd: null };
  const mult = p.kind === "leap" ? 100 : 1; // options contracts are 100 shares
  return {
    pct: Math.round(((mark - p.entry) / p.entry) * 10000) / 100,
    usd: Math.round((mark - p.entry) * p.qty * mult * 100) / 100,
  };
}

export default function Portfolio({
  positions,
  prices,
  onChanged,
}: {
  positions: Position[];
  prices: Record<string, number>;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [hidden, setHidden] = useState<number[]>([]); // deleted, waiting out the Undo window
  const [f, setF] = useState({
    asset: "", kind: "crypto", qty: "", entry: "", current: "", strike: "", expiry: "", notes: "",
  });

  const add = async () => {
    const qty = parseFloat(f.qty), entry = parseFloat(f.entry);
    if (!f.asset || isNaN(qty) || isNaN(entry)) return;
    await api.post("/api/positions", {
      asset: f.asset, kind: f.kind, qty, entry,
      current: f.current ? parseFloat(f.current) : null,
      strike: f.strike ? parseFloat(f.strike) : null,
      expiry: f.expiry || null,
      notes: f.notes,
    });
    setF({ asset: "", kind: "crypto", qty: "", entry: "", current: "", strike: "", expiry: "", notes: "" });
    setAdding(false);
    onChanged();
  };

  const updateMark = async (p: Position) => {
    const v = await askText(`Current mark for ${p.asset}${p.kind === "leap" ? " (per contract)" : ""}:`, String(p.current ?? ""));
    if (v == null) return;
    const current = parseFloat(v);
    if (isNaN(current)) return;
    await api.patch(`/api/positions/${p.id}`, { current });
    onChanged();
  };

  const totalUsd = positions.filter((p) => !hidden.includes(p.id)).reduce((sum, p) => sum + (pnl(p, prices[p.asset]).usd ?? 0), 0);
  const live = positions.filter((p) => !hidden.includes(p.id));
  const crypto = live.filter((p) => p.kind === "crypto");
  const leaps = live.filter((p) => p.kind === "leap");

  const Row = ({ p }: { p: Position }) => {
    const { pct, usd } = pnl(p, prices[p.asset]);
    const tone = (pct ?? 0) > 0 ? "text-up" : (pct ?? 0) < 0 ? "text-down" : "text-dim";
    return (
      <SwipeRow label="Delete position"
                className="flex items-center gap-3 pl-4 pr-4 [@media(hover:hover)]:pr-1 min-h-12 text-body hover:bg-panel2 cursor-pointer"
                onDelete={() => deferDelete({
                  message: `${p.asset} removed`,
                  hide: () => setHidden((h) => [...h, p.id]),
                  restore: () => setHidden((h) => h.filter((i) => i !== p.id)),
                  commit: () => api.del(`/api/positions/${p.id}`).then(() => { onChanged(); setHidden((h) => h.filter((i) => i !== p.id)); }),
                })}>
        <div className="contents" onClick={() => updateMark(p)} title="Update the current price">
        <span className="min-w-0 flex-1 py-2">
        <span className="block font-semibold text-txt">{p.asset}</span>
        {p.kind === "leap" ? (
          <span className="block text-dim text-note tabular-nums">
            {fmtQty(p.qty)}× ${fmtPrice(p.strike)}C {p.expiry ?? ""}
          </span>
        ) : (
          <span className="block text-dim text-note tabular-nums">{fmtQty(p.qty)} @ {fmtPrice(p.entry)}</span>
        )}
        </span>
        <span className="shrink-0 text-right">
        <span className={`block font-semibold tabular-nums ${tone}`}>
          {pct != null ? fmtPct(pct, 2) : "Set price"}
        </span>
        {usd != null && (
          <span className={`block tabular-nums text-note ${tone}`}>
            {isHidden() ? MASK : <>{usd >= 0 ? "+" : "−"}${Math.abs(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</>}
          </span>
        )}
        </span>
        </div>
      </SwipeRow>
    );
  };

  return (
    <section className="panel flex flex-col sm:max-h-[480px]">
      <div className="panel-head">
        <span className="panel-title"><Briefcase size={14} />Positions</span>
        <div className="flex items-center gap-2">
          <span className={`text-note font-bold tabular-nums ${totalUsd > 0 ? "text-up" : totalUsd < 0 ? "text-down" : "text-dim"}`}>
            {isHidden() ? MASK : <>{totalUsd >= 0 ? "+" : "−"}${Math.abs(Math.round(totalUsd)).toLocaleString()}</>}
          </span>
          <button className="btn btn-primary !py-1 !px-2" onClick={() => setAdding(!adding)} aria-label="Add a position" aria-expanded={adding}>
            <Plus size={14} strokeWidth={2.6} />
          </button>
        </div>
      </div>

      {adding && (
        <div className="p-3 border-b border-edge space-y-2 bg-panel2">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <label className="field-wrap"><span className="field-label">Asset</span>
              <input className="field" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="next" value={f.asset} onChange={(e) => setF({ ...f, asset: e.target.value.toUpperCase() })} />
            </label>
            <label className="field-wrap"><span className="field-label">Type</span>
              <select className="field" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
                <option value="crypto">Crypto</option>
                <option value="leap">LEAP call</option>
              </select>
            </label>
            <label className="field-wrap max-sm:col-span-2"><span className="field-label">Qty</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="field-wrap"><span className="field-label">{f.kind === "leap" ? "Entry (per contract)" : "Entry price"}</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={f.entry} onChange={(e) => setF({ ...f, entry: e.target.value })} />
            </label>
            <label className="field-wrap"><span className="field-label">Current mark (optional)</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint={f.kind === "leap" ? "next" : "done"} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })}
                     onKeyDown={f.kind === "leap" ? undefined : (e) => e.key === "Enter" && add()} />
            </label>
          </div>
          {f.kind === "leap" && (
            <div className="grid grid-cols-2 gap-2">
              <label className="field-wrap"><span className="field-label">Strike</span>
                <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={f.strike} onChange={(e) => setF({ ...f, strike: e.target.value })} />
              </label>
              <label className="field-wrap"><span className="field-label">Expiry</span>
                <input className="field" type="date" enterKeyHint="done" value={f.expiry} onChange={(e) => setF({ ...f, expiry: e.target.value })} />
              </label>
            </div>
          )}
          <button className="btn btn-primary w-full" onClick={add}>Add position</button>
        </div>
      )}

      <div className="overflow-y-auto">
        {positions.length === 0 && (
          <p className="px-4 py-8 text-center text-body text-dim">Add a swing or a LEAP to track its profit here.</p>
        )}
        {crypto.length > 0 && (
          <div className="px-4 pt-3 pb-1 text-note font-semibold text-dim">Crypto swings</div>
        )}
        {crypto.map((p) => <Row key={p.id} p={p} />)}
        {leaps.length > 0 && (
          <div className="px-4 pt-3 pb-1 text-note font-semibold text-dim">LEAP options</div>
        )}
        {leaps.map((p) => <Row key={p.id} p={p} />)}
      </div>
    </section>
  );
}
