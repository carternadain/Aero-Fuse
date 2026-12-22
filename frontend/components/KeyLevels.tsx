"use client";

import { useState } from "react";
import { Layers, Plus, TriangleAlert } from "lucide-react";
import type { Level } from "@/lib/types";
import { api, fmtPrice, sentence } from "@/lib/api";
import SwipeRow, { deferDelete } from "./SwipeRow";
import Select from "./Select";
import { Empty, Sheet, SheetActions } from "./ui";

const KIND_COLORS: Record<string, string> = {
  liquidity: "text-cyan",
  support: "text-up",
  resistance: "text-down",
  fib: "text-amber",
};

export default function KeyLevels({
  levels,
  prices,
  onChanged,
}: {
  levels: Level[];
  prices: Record<string, number>;
  onChanged: () => void;
}) {
  const [f, setF] = useState({ asset: "SOL", price: "", label: "", kind: "liquidity" });
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string[]>([]); // deleted, waiting out the Undo window

  const add = async () => {
    const price = parseFloat(f.price);
    if (!f.asset || isNaN(price)) { setErr("Enter an asset and a price."); return; }
    setErr(null);
    await api.post("/api/levels", { ...f, price });
    setF({ ...f, price: "", label: "" });
    setAdding(false);
    onChanged();
  };

  const shownLevels = levels.filter((l) => !hidden.includes(String(l.id)));
  const grouped = shownLevels.reduce<Record<string, Level[]>>((acc, l) => {
    (acc[l.asset] ??= []).push(l);
    return acc;
  }, {});

  return (
    <section className="panel flex flex-col sm:max-h-[480px]">
      <div className="panel-head">
        <span className="panel-title"><Layers size={14} />Key levels</span>
        <button className="btn btn-primary btn-icon" onClick={() => setAdding(true)} aria-label="Add a level"><Plus size={16} /></button>
      </div>

      <div className="overflow-y-auto">
        {shownLevels.length === 0 && (
          <Empty action={{ label: "Add a level", onClick: () => setAdding(true) }}>Save prices you want to watch, like last week&apos;s high.</Empty>
        )}
        {Object.entries(grouped).map(([asset, ls]) => {
          const live = prices[asset];
          return (
            <div key={asset}>
              <div className="list-head">
                <span>{asset}</span>
                {live && <span className="font-normal text-dim tabular-nums">now ${fmtPrice(live)}</span>}
              </div>
              {ls.map((l) => {
                const proximity = live ? Math.abs(live - l.price) / l.price : null;
                const near = proximity !== null && proximity < 0.015; // within 1.5%
                return (
                  <SwipeRow key={l.id} label="Delete level"
                            className={`flex items-center gap-3 pl-4 pr-4 min-h-11 text-body ${near ? "!bg-amber/10" : ""}`}
                            onDelete={() => {
                              const id = String(l.id);
                              deferDelete({
                                message: "Level deleted",
                                hide: () => setHidden((h) => [...h, id]),
                                restore: () => setHidden((h) => h.filter((i) => i !== id)),
                                commit: () => api.del(`/api/levels/${l.id}`).then(() => { onChanged(); setHidden((h) => h.filter((i) => i !== id)); }),
                              });
                            }}>
                    {near && <TriangleAlert size={11} className="live-dot text-amber shrink-0" />}
                    <span className={`w-[4.5rem] shrink-0 font-semibold tabular-nums ${KIND_COLORS[l.kind] ?? "text-txt"}`}>
                      {fmtPrice(l.price)}
                    </span>
                    <span className="text-dim truncate flex-1">{l.label || sentence(l.kind)}</span>
                    {near && <span className="text-note text-amber font-semibold whitespace-nowrap">Price near</span>}
                  </SwipeRow>
                );
              })}
            </div>
          );
        })}
      </div>
      {adding && (
        <Sheet title="Add a level" onClose={() => setAdding(false)}>
          <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); add(); }}>
          <div className="grid grid-cols-2 gap-3">
            <label className="field-wrap"><span className="field-label">Asset</span>
              <input className="field" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="next" value={f.asset} onChange={(e) => setF({ ...f, asset: e.target.value.toUpperCase() })} />
            </label>
            <label className="field-wrap"><span className="field-label">Price</span>
              <input className="field" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="field-wrap"><span className="field-label">Label</span>
              <input className="field" autoComplete="off" enterKeyHint="go" placeholder="Weekly high" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
            </label>
            <label className="field-wrap"><span className="field-label">Kind</span>
              <Select className="field" value={f.kind} onChange={(v) => setF({ ...f, kind: v })}>
                <option value="liquidity">Liquidity</option>
                <option value="support">Support</option>
                <option value="resistance">Resistance</option>
                <option value="fib">Fib</option>
              </Select>
            </label>
          </div>
          <SheetActions error={err} submit="Add level" />
          </form>
        </Sheet>
      )}
    </section>
  );
}
