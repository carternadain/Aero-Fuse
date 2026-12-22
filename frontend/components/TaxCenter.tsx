"use client";

import InfoTip from "./InfoTip";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { api, sentence } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { fmtUsd } from "./NetWorth";
import { askConfirm } from "./DialogHost";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";

type Term = "short" | "long";
interface Wash { status: "flagged" | "possible"; reason: string }
interface Realized {
  source: "trade" | "sale"; id: number; symbol: string; kind: string; direction: string | null; qty: number | null;
  acquired: string; sold: string; cost: number | null; proceeds: number | null; gain: number | null;
  term: Term; needs_cost: boolean; wash: Wash | null;
}
interface Candidate {
  holding_id: number; symbol: string; display: string; kind: string; label: string; value: number; loss: number;
  term: Term | null; acquired: string | null; est_saved: number; wash_note: string; rebuy_after: string | null;
}
interface TaxReport {
  year: number; years: number[];
  settings: { filing: "single" | "mfj"; income: number | null; state_rate: number; carryover: number };
  rates: { ordinary: number; ltcg: number; niit: number; state: number; assumed: boolean };
  summary: {
    st_gain: number; st_loss: number; lt_gain: number; lt_loss: number; net_st: number; net_lt: number; net: number;
    carryover_used: number; deductible_loss: number; carry_forward: number; est_tax: number; already_saved: number;
  };
  realized: Realized[]; harvest: Candidate[]; harvest_total: { loss: number; est_saved: number };
  wash: { symbol: string; sold: string; loss: number; status: "flagged" | "possible"; reason: string }[];
  missing_cost: number; days_left: number;
}

type Pane = "harvest" | "realized" | "wash";
const PANES: { key: Pane; label: string }[] = [
  { key: "harvest", label: "Losses" }, { key: "realized", label: "Realized" }, { key: "wash", label: "Wash sales" },
];
const num = (s: string) => parseFloat(s.replace(/[$,%]/g, ""));
const short = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
const today = () => new Date().toISOString().slice(0, 10);

function Chip({ term }: { term: Term | null }) {
  return (
    <span className="text-caption font-semibold text-dim border border-edge2 rounded px-1 py-px">
      {term === "long" ? "LT" : term === "short" ? "ST" : "ST?"}
    </span>
  );
}

const gainTone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-txt");

/** Realized gains, loss-harvesting ideas and wash-sale warnings. Estimates only. */
export default function TaxCenter() {
  const [year, setYear] = useState<number | null>(null);
  const [d, setD] = useState<TaxReport | null>(null);
  const [err, setErr] = useState(false);
  const [pane, setPane] = useState<Pane>("harvest");
  const [setupOpen, setSetupOpen] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback((y: number | null) => {
    api.get<TaxReport>(`/api/taxes${y ? `?year=${y}` : ""}`).then((r) => { setD(r); setErr(false); }).catch(() => setErr(true));
  }, []);
  useEffect(() => { load(year); }, [year, load]);

  if (!d) {
    return err
      ? (
        <div className="panel px-4 py-5">
          <p className="text-body text-dim">Couldn&apos;t load tax estimates.</p>
          <button className="btn min-h-10 mt-2" onClick={() => { setErr(false); load(year); }}>Try again</button>
        </div>
      )
      : <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-40" /></div>;
  }
  const s = d.summary;
  const refresh = () => load(year);

  return (
    <div className="space-y-3">
      <section className="panel overflow-hidden">
        <div className="panel-head">
          <div className="min-w-0">
            <h3 className="panel-title">So far in {d.year}</h3>
            {d.days_left > 0 && <p className="text-note text-dim mt-0.5">{d.days_left} day{d.days_left === 1 ? "" : "s"} left to sell a loss this year</p>}
          </div>
          <div className="flex items-center gap-1">
            {d.years.length > 1 && (
              <select className="field !w-auto min-h-10" aria-label="Tax year" value={d.year} onChange={(e) => setYear(+e.target.value)}>
                {d.years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            )}
            <InfoTip topic="tax estimates">
              <p>Estimates for planning, not tax advice. US federal 2026 rules.
                {d.rates.assumed && ` Using ${Math.round(d.rates.ordinary * 100)}% / ${Math.round(d.rates.ltcg * 100)}% until you set your income.`}</p>
            </InfoTip>
          </div>
        </div>
        <StatRow className="lg:grid-cols-4 !border-b-0">
          <StatTile label={s.est_tax < 0 ? "Tax saved" : "Estimated tax"} value={fmtUsd(Math.abs(s.est_tax))} tone={s.est_tax < 0 ? "up" : undefined} />
          <StatTile label="Saved by losses" value={fmtUsd(s.already_saved)} tone={s.already_saved > 0 ? "up" : undefined} />
          <StatTile label="Short-term gains" value={fmtUsd(s.net_st)} tone={s.net_st > 0 ? "up" : s.net_st < 0 ? "down" : undefined} />
          <StatTile label="Long-term gains" value={fmtUsd(s.net_lt)} tone={s.net_lt > 0 ? "up" : s.net_lt < 0 ? "down" : undefined} />
        </StatRow>
      </section>
      {s.carry_forward > 0 && (
        <p className="text-note text-dim">{fmtUsd(s.carry_forward)} of losses carry forward to next year.</p>
      )}

      <div className="flex p-1 rounded-xl border border-edge bg-panel max-w-md">
        {PANES.map(({ key, label }) => (
          <button key={key} onClick={() => { if (key !== pane) haptic(); setPane(key); }}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-10 rounded-lg text-note font-bold transition-colors ${
                    pane === key ? "bg-panel2 text-up shadow-sm" : "text-dim hover:text-txt"
                  }`}>
            {label}
            {key === "wash" && d.wash.length > 0 && (
              <span className="min-w-[15px] h-[15px] px-1 rounded-full bg-amber text-bg text-caption font-extrabold flex items-center justify-center">{d.wash.length}</span>
            )}
          </button>
        ))}
      </div>

      {pane === "harvest" && <HarvestPane d={d} onChanged={refresh} />}
      {pane === "realized" && <RealizedPane d={d} adding={adding} setAdding={setAdding} onChanged={refresh} />}
      {pane === "wash" && (
        <div className="panel">
          {d.wash.length === 0 ? (
            <p className="px-4 py-5 text-note text-dim">No wash-sale risks found.</p>
          ) : d.wash.map((w, i) => (
            <div key={i} className="flex items-start gap-3 px-4 py-3 border-t border-edge/50 first:border-t-0 text-note">
              <div className="min-w-0 flex-1">
                <div className="text-body font-bold text-txt">{w.symbol}
                  <span className="ml-1.5 text-note font-normal text-dim">sold {short(w.sold)}</span>
                </div>
                <div className="text-note text-dim">{w.reason}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="tabular-nums font-bold text-down">{fmtUsd(-Math.abs(w.loss))}</div>
                <span className={`text-caption font-semibold ${w.status === "flagged" ? "text-warn" : "text-faint"}`}>
                  {sentence(w.status)}
                </span>
              </div>
            </div>
          ))}
          <p className="px-3 py-2 border-t border-edge text-note text-dim">Crypto isn&apos;t covered by the wash-sale rule today.</p>
        </div>
      )}

      <div className="panel">
        <button className="w-full flex items-center gap-2 px-4 min-h-12 text-left" aria-expanded={setupOpen}
                onClick={() => setSetupOpen(!setupOpen)}>
          <span className="text-head font-semibold text-txt">Your tax setup</span>
          <ChevronDown size={14} className={`ml-auto text-faint transition-transform ${setupOpen ? "" : "-rotate-90"}`} />
        </button>
        {setupOpen && <Setup d={d} onSaved={(r) => setD(r)} />}
      </div>
    </div>
  );
}

function HarvestPane({ d, onChanged }: { d: TaxReport; onChanged: () => void }) {
  const [dates, setDates] = useState<Record<number, string>>({});
  const saveDate = async (id: number) => {
    if (!dates[id]) return;
    await api.put(`/api/taxes/holdings/${id}`, { acquired: dates[id] });
    haptic();
    onChanged();
  };
  if (!d.harvest.length) {
    return (
      <p className="panel px-4 py-5 text-note text-dim">
        {d.days_left > 0 ? "No holdings at a loss right now." : `${d.year} is closed, so there's nothing left to sell at a loss.`}
      </p>
    );
  }
  return (
    <div className="panel">
      <div className="px-4 py-3 text-note font-bold text-txt">
        Sell every loss and save <span className="text-up tabular-nums">~{fmtUsd(d.harvest_total.est_saved)}</span>
        <span className="ml-1.5 text-note font-normal text-dim">on {fmtUsd(d.harvest_total.loss)} of losses</span>
      </div>
      {d.harvest.map((h) => (
        <div key={h.holding_id} className="px-4 py-3 border-t border-edge/50 text-note">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-body font-bold text-txt">{h.display}
                {h.label && <span className="ml-1.5 text-note font-normal text-dim">{h.label}</span>}
              </div>
              <div className="text-note text-dim">
                {h.rebuy_after ? `Don't rebuy before ${short(h.rebuy_after)}` : h.wash_note}
              </div>
              {h.rebuy_after && h.wash_note && <div className="text-caption text-warn">{h.wash_note}</div>}
            </div>
            <div className="text-right shrink-0">
              <div className="tabular-nums font-bold text-down">{fmtUsd(-Math.abs(h.loss))} <Chip term={h.term} /></div>
              <div className="text-caption text-up tabular-nums">~{fmtUsd(h.est_saved)} saved</div>
            </div>
          </div>
          {!h.acquired && !(h.holding_id in dates) && (
            <button className="min-h-10 -mb-2 flex items-center gap-1 rounded-lg text-note font-semibold text-up focus-visible:outline-2 focus-visible:outline-cyan"
                    onClick={() => setDates({ ...dates, [h.holding_id]: "" })}>
              Add the date you bought it
            </button>
          )}
          {!h.acquired && h.holding_id in dates && (
            <div className="flex gap-2 mt-2 items-center">
              <span className="text-caption text-faint shrink-0">Bought on</span>
              <input className="field min-h-10" type="date" max={today()} value={dates[h.holding_id] ?? ""}
                     onChange={(e) => setDates({ ...dates, [h.holding_id]: e.target.value })} />
              <button className="btn !min-h-10" onClick={() => saveDate(h.holding_id)}>Save</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function RealizedPane({ d, adding, setAdding, onChanged }: {
  d: TaxReport; adding: boolean; setAdding: (b: boolean) => void; onChanged: () => void;
}) {
  const [costs, setCosts] = useState<Record<number, string>>({});
  const saveCost = async (id: number) => {
    const v = num(costs[id] ?? "");
    if (!(v > 0)) return;
    await api.put(`/api/taxes/trades/${id}`, { cost: v });
    haptic();
    onChanged();
  };
  const delSale = (r: Realized) =>
    askConfirm(`Remove ${r.symbol} sale?`).then((ok) => { if (ok) api.del(`/api/taxes/sales/${r.id}`).then(onChanged); });

  return (
    <div className="panel">
      {d.missing_cost > 0 && (
        <p className="px-3 py-2 text-caption text-warn border-b border-edge">
          {d.missing_cost} closed {d.missing_cost === 1 ? "trade needs" : "trades need"} a size to count toward your gains.
        </p>
      )}
      {d.realized.length === 0 && <p className="px-4 py-5 text-note text-dim">Nothing sold in {d.year} yet.</p>}
      {d.realized.map((r) => (
        <div key={`${r.source}-${r.id}`} className="px-4 py-3 border-t border-edge/50 first:border-t-0 text-note">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-body font-bold text-txt">{r.symbol}
                <span className="ml-1.5 text-note font-normal text-dim">
                  sold {short(r.sold)}{r.source === "trade" ? " · journal" : ""}
                </span>
              </div>
              {r.wash && <div className="text-caption text-warn">Wash sale {r.wash.status}: {r.wash.reason}</div>}
            </div>
            <Chip term={r.term} />
            {r.gain != null && (
              <span className={`tabular-nums font-bold w-20 text-right ${gainTone(r.gain)}`}>{fmtUsd(r.gain)}</span>
            )}
            {r.source === "sale" && (
              <button className="icon-btn !min-h-10 !min-w-10 justify-center" aria-label="Delete sale" onClick={() => delSale(r)}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
          {r.needs_cost && (
            <div className="flex gap-2 mt-2 items-center">
              <input className="field min-h-10" inputMode="decimal" placeholder="$ in this trade"
                     value={costs[r.id] ?? ""} onChange={(e) => setCosts({ ...costs, [r.id]: e.target.value })} />
              <button className="btn !min-h-10" onClick={() => saveCost(r.id)}>Save</button>
            </div>
          )}
        </div>
      ))}
      {adding
        ? <SaleForm onDone={(changed) => { setAdding(false); if (changed) onChanged(); }} />
        : (
          <div className="p-3 border-t border-edge">
            <button className="btn !min-h-10 w-full" onClick={() => setAdding(true)}><Plus size={14} />Add a sale</button>
          </div>
        )}
    </div>
  );
}

function SaleForm({ onDone }: { onDone: (changed: boolean) => void }) {
  const [f, setF] = useState({ symbol: "", kind: "stock", acquired: "", sold: today(), proceeds: "", cost: "" });
  const save = async () => {
    const proceeds = num(f.proceeds), cost = num(f.cost);
    if (!f.symbol.trim() || !f.acquired || !f.sold || isNaN(proceeds) || !(cost >= 0)) return;
    await api.post("/api/taxes/sales", {
      symbol: f.symbol.trim().toUpperCase(), kind: f.kind, acquired: f.acquired, sold: f.sold, proceeds, cost,
    });
    haptic();
    onDone(true);
  };
  return (
    <div className="p-3 space-y-2 border-t border-edge bg-panel2/30">
      <div className="grid grid-cols-2 gap-2">
        <input className="field min-h-10" placeholder="Symbol" value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })} />
        <select className="field min-h-10" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="stock">Stock</option><option value="crypto">Crypto</option><option value="option">Option</option>
        </select>
        <label className="text-caption text-faint">Bought
          <input className="field min-h-10 mt-0.5" type="date" max={today()} value={f.acquired} onChange={(e) => setF({ ...f, acquired: e.target.value })} />
        </label>
        <label className="text-caption text-faint">Sold
          <input className="field min-h-10 mt-0.5" type="date" max={today()} value={f.sold} onChange={(e) => setF({ ...f, sold: e.target.value })} />
        </label>
        <input className="field min-h-10" inputMode="decimal" placeholder="Proceeds $" value={f.proceeds} onChange={(e) => setF({ ...f, proceeds: e.target.value })} />
        <input className="field min-h-10" inputMode="decimal" placeholder="Cost $" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
      </div>
      <div className="flex gap-2 justify-end">
        <button className="btn !min-h-10" onClick={() => onDone(false)}>Cancel</button>
        <button className="btn btn-primary !min-h-10" onClick={save}>Save sale</button>
      </div>
    </div>
  );
}

function Setup({ d, onSaved }: { d: TaxReport; onSaved: (r: TaxReport) => void }) {
  const st = d.settings;
  const [f, setF] = useState({
    filing: st.filing, income: st.income != null ? String(st.income) : "",
    state: st.state_rate ? String(st.state_rate) : "", carry: st.carryover ? String(st.carryover) : "",
  });
  const save = async () => {
    const income = num(f.income);
    const r = await api.put<TaxReport>("/api/taxes/settings", {
      filing: f.filing, income: isNaN(income) ? null : income, state_rate: num(f.state) || 0, carryover: num(f.carry) || 0,
    });
    haptic();
    onSaved(r);
  };
  return (
    <div className="p-3 space-y-2 border-t border-edge">
      <div className="flex p-1 rounded-xl border border-edge bg-panel max-w-md">
        {([["single", "Single"], ["mfj", "Married joint"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setF({ ...f, filing: k })}
                  className={`flex-1 min-h-10 rounded-lg text-note font-bold transition-colors ${
                    f.filing === k ? "bg-panel2 text-up shadow-sm" : "text-dim hover:text-txt"
                  }`}>{label}</button>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="text-caption text-faint">Taxable income $
          <input className="field min-h-10 mt-0.5" inputMode="decimal" placeholder="e.g. 85000" value={f.income} onChange={(e) => setF({ ...f, income: e.target.value })} />
        </label>
        <label className="text-caption text-faint">State tax %
          <input className="field min-h-10 mt-0.5" inputMode="decimal" placeholder="0" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} />
        </label>
        <label className="text-caption text-faint">Loss carryover $
          <input className="field min-h-10 mt-0.5" inputMode="decimal" placeholder="0" value={f.carry} onChange={(e) => setF({ ...f, carry: e.target.value })} />
        </label>
      </div>
      <div className="flex justify-end">
        <button className="btn btn-primary !min-h-10" onClick={save}>Save</button>
      </div>
    </div>
  );
}
