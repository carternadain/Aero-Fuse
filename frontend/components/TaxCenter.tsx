"use client";

import InfoTip from "./InfoTip";
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Landmark, Plus, Trash2 } from "lucide-react";
import { localToday } from "@/lib/categories";
import { api, sentence } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { fmtUsd } from "./NetWorth";
import { askConfirm, askText } from "./DialogHost";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import Select from "./Select";
import { Empty, Seg, Sheet, SheetActions } from "./ui";

type Term = "short" | "long";
interface Wash { status: "flagged" | "possible"; reason: string }
interface Realized {
  source: "trade" | "sale" | "toobit"; id: number; symbol: string; kind: string; direction: string | null; qty: number | null;
  acquired: string; sold: string; cost: number | null; proceeds: number | null; gain: number | null;
  term: Term; needs_cost: boolean; wash: Wash | null;
}
interface Candidate {
  holding_id: number; symbol: string; display: string; kind: string; label: string; value: number; loss: number;
  term: Term | null; acquired: string | null; est_saved: number; wash_note: string; rebuy_after: string | null;
}
interface TaxReport {
  year: number; years: number[]; rules_year: number;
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

/** Sales can still count for this year, December 31 included. */
const yearOpen = (d: TaxReport) => d.year >= new Date().getFullYear();

type Pane = "harvest" | "realized" | "wash";
const PANES: { key: Pane; label: string }[] = [
  { key: "harvest", label: "Losses" }, { key: "realized", label: "Realized" }, { key: "wash", label: "Wash sales" },
];
const num = (s: string) => parseFloat(s.replace(/[$,%]/g, ""));
const short = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });

function Chip({ term }: { term: Term | null }) {
  return (
    <span className="text-caption font-semibold text-dim border border-edge2 rounded px-1 py-px">
      {term === "long" ? "Long term" : term === "short" ? "Short term" : "Term unknown"}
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
        <div className="panel"><Empty retry={() => { setErr(false); load(year); }}>Couldn&apos;t load your tax estimates.</Empty></div>
      )
      : <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-40" /></div>;
  }
  const s = d.summary;
  const refresh = () => load(year);

  const open = yearOpen(d);

  return (
    <div className="space-y-3">
      <section className="panel overflow-hidden">
        <div className="panel-head">
          <div className="min-w-0">
            <h3 className="panel-title"><Landmark size={14} />{open ? `So far in ${d.year}` : `All of ${d.year}`}</h3>
            {open && d.days_left <= 90 && (
              <p className="text-note text-dim pl-[31px]">
                {d.days_left ? `${d.days_left} day${d.days_left === 1 ? "" : "s"} left to sell a loss this year` : "Last day to sell a loss this year"}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1">
            {d.years.length > 1 && (
              <Select className="field !w-auto min-h-10" aria-label="Tax year" value={d.year} onChange={(v) => setYear(+v)}>
                {d.years.map((y) => <option key={y} value={y}>{y}</option>)}
              </Select>
            )}
            <InfoTip topic="tax estimates">
              <p>Estimates for planning, not tax advice. US federal {d.rules_year} rules.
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

      <Seg className="max-w-md" label="Tax details" value={pane} onChange={setPane}
           options={PANES.map(({ key, label }) => [key, <>{label}{key === "wash" && d.wash.length > 0 && <span className="ml-1.5 text-amber tabular-nums">{d.wash.length}</span>}</>] as const)} />

      {pane === "harvest" && <HarvestPane d={d} onChanged={refresh} />}
      {pane === "realized" && <RealizedPane d={d} adding={adding} setAdding={setAdding} onChanged={refresh} />}
      {pane === "wash" && (
        <div className="panel">
          {d.wash.length === 0 ? (
            <Empty>No wash-sale risks found.</Empty>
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
        <button className="w-full flex items-center gap-3 px-4 py-2.5 min-h-[60px] text-left active:bg-panel2 [@media(hover:hover)]:hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan"
                onClick={() => setSetupOpen(true)}>
          <span className="flex-1 min-w-0">
            <span className="block text-head font-semibold text-txt">Your tax setup</span>
            <span className="block text-note text-dim tabular-nums">
              {d.settings.filing === "mfj" ? "Married, filing jointly" : "Single"} · {d.settings.income != null ? `${fmtUsd(d.settings.income)} income` : "income not set"}
              {d.settings.state_rate ? ` · ${d.settings.state_rate}% state` : ""}
            </span>
          </span>
          <ChevronRight size={16} className="shrink-0 text-faint" aria-hidden />
        </button>
      </div>
      {setupOpen && <Setup d={d} onClose={() => setSetupOpen(false)} onSaved={(r) => { setD(r); setSetupOpen(false); }} />}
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
      <div className="panel"><Empty>
        {yearOpen(d) ? "No holdings at a loss right now, so there is nothing to sell for a tax break." : `${d.year} is closed, so there's nothing left to sell at a loss.`}
      </Empty></div>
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
              <input className="field min-h-10" type="date" max={localToday()} value={dates[h.holding_id] ?? ""}
                     onChange={(e) => setDates({ ...dates, [h.holding_id]: e.target.value })} />
              <button className="btn" onClick={() => saveDate(h.holding_id)}>Save</button>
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
  const askCost = async (r: Realized) => {
    const v = num((await askText(`How many dollars were in this ${r.symbol} trade?`)) ?? "");
    if (!(v > 0)) return;
    await api.put(`/api/taxes/trades/${r.id}`, { cost: v });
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
      {d.realized.length === 0 && <Empty action={{ label: "Add a sale", onClick: () => setAdding(true) }}>Nothing sold in {d.year}{yearOpen(d) && " yet"}. Add a sale to see its effect on your tax.</Empty>}
      {d.realized.map((r) => (
        <div key={`${r.source}-${r.id}`} className="px-4 py-3 border-t border-edge/50 first:border-t-0 text-note">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-body font-bold text-txt">{r.symbol}
                <span className="ml-1.5 text-note font-normal text-dim">
                  {r.source === "toobit" ? `${(r.qty ?? 0).toLocaleString("en-US")} trades · ${short(r.acquired)} to ${short(r.sold)}` : `sold ${short(r.sold)}`}{r.source === "trade" ? " · journal" : ""}
                </span>
              </div>
              {r.wash && <div className="text-caption text-warn">Wash sale {r.wash.status}: {r.wash.reason}</div>}
            </div>
            <Chip term={r.term} />
            {r.gain != null && (
              <span className={`tabular-nums font-bold w-20 text-right ${gainTone(r.gain)}`}>{fmtUsd(r.gain)}</span>
            )}
            {r.needs_cost && <button className="btn" onClick={() => askCost(r)}>Add amount</button>}
            {r.source === "sale" && (
              <button className="icon-btn !min-h-10 !min-w-10 justify-center" aria-label="Delete sale" onClick={() => delSale(r)}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>
      ))}
      {d.realized.length > 0 && (
        <div className="p-3 border-t border-edge"><button className="btn w-full" onClick={() => setAdding(true)}><Plus size={14} aria-hidden />Add a sale</button></div>
      )}
      {adding && <SaleForm onDone={(changed) => { setAdding(false); if (changed) onChanged(); }} />}
    </div>
  );
}

function SaleForm({ onDone }: { onDone: (changed: boolean) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState({ symbol: "", kind: "stock", acquired: "", sold: localToday(), proceeds: "", cost: "" });
  const save = async () => {
    const proceeds = num(f.proceeds), cost = num(f.cost);
    if (!f.symbol.trim() || !f.acquired || !f.sold || isNaN(proceeds) || !(cost >= 0)) { setErr("Fill in the symbol, both dates, what you sold it for and what you paid."); return; }
    setErr(null);
    await api.post("/api/taxes/sales", {
      symbol: f.symbol.trim().toUpperCase(), kind: f.kind, acquired: f.acquired, sold: f.sold, proceeds, cost,
    });
    haptic();
    onDone(true);
  };
  return (
    <Sheet title="Add a sale" onClose={() => onDone(false)}>
      <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="grid grid-cols-2 gap-3">
          <label className="field-wrap"><span className="field-label">Symbol</span>
            <input className="field uppercase" placeholder="VOO" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Type</span>
            <Select className="field" value={f.kind} onChange={(v) => setF({ ...f, kind: v })}>
              <option value="stock">Stock / ETF</option><option value="crypto">Crypto</option><option value="option">Option</option>
            </Select></label>
          <label className="field-wrap"><span className="field-label">Bought</span>
            <input className="field tabular-nums" type="date" max={localToday()} value={f.acquired} onChange={(e) => setF({ ...f, acquired: e.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Sold</span>
            <input className="field tabular-nums" type="date" max={localToday()} value={f.sold} onChange={(e) => setF({ ...f, sold: e.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Sold for</span>
            <input className="field tabular-nums" inputMode="decimal" placeholder="$0" autoComplete="off" value={f.proceeds} onChange={(e) => setF({ ...f, proceeds: e.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Paid</span>
            <input className="field tabular-nums" inputMode="decimal" placeholder="$0" autoComplete="off" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></label>
        </div>
        <SheetActions error={err} submit="Add sale" />
      </form>
    </Sheet>
  );
}

function Setup({ d, onClose, onSaved }: { d: TaxReport; onClose: () => void; onSaved: (r: TaxReport) => void }) {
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
    <Sheet title="Your tax setup" onClose={onClose}>
      <form className="sheet-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Seg label="Filing status" value={f.filing} onChange={(filing) => setF({ ...f, filing })} options={[["single", "Single"], ["mfj", "Married, jointly"]]} />
          <label className="field-wrap"><span className="field-label">Taxable income a year</span>
            <input className="field tabular-nums" inputMode="decimal" placeholder="$85,000" autoComplete="off" value={f.income} onChange={(e) => setF({ ...f, income: e.target.value })} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label className="field-wrap"><span className="field-label">State tax rate (%)</span>
            <input className="field tabular-nums" inputMode="decimal" placeholder="0" autoComplete="off" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Losses from past years</span>
            <input className="field tabular-nums" inputMode="decimal" placeholder="$0" autoComplete="off" value={f.carry} onChange={(e) => setF({ ...f, carry: e.target.value })} /></label>
        </div>
        <SheetActions submit="Save changes" />
      </form>
    </Sheet>
  );
}
