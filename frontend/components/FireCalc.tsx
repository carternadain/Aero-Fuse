"use client";

import { useMemo, useState } from "react";
import {
  Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { Flame } from "lucide-react";
import { FIRE_DEFAULTS, readFire, saveFire, useFacts, yearlySpend, type FireInputs, type SavedFire } from "@/lib/facts";
import { useLive } from "@/lib/live";
import { setAge, useAge } from "@/lib/profile";
import { fmtUsd } from "./NetWorth";
import StatTile, { StatRow } from "./StatTile";

/** Axis ticks: $250k, $1.5M */
const short = (v: number) => (v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${v}`);

function Slider({
  label, value, min, max, step, fmt, onChange,
}: {
  label: string; value: number; min: number; max: number; step: number;
  fmt: (v: number) => string; onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex justify-between gap-2 text-body mb-1">
        <span className="text-dim">{label}</span>
        <span className="text-txt font-semibold tabular-nums">{fmt(value)}</span>
      </div>
      <input
        type="range" aria-label={label} min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-1 accent-up cursor-pointer"
      />
    </div>
  );
}

export default function FireCalc() {
  const [saved, setSaved] = useState<SavedFire>(readFire);
  const age = useAge();
  const { facts } = useFacts();
  const { totals } = useLive();

  // Your real numbers fill every slider you haven't moved.
  const own = (k: keyof FireInputs) => saved.touched.includes(k);
  const inp: FireInputs = {
    ...saved,
    currentNW: own("currentNW") || !totals ? saved.currentNW : Math.max(0, Math.round(totals.net_worth)),
    monthlyInvest: own("monthlyInvest") || !facts ? saved.monthlyInvest : Math.round(facts.putting_away),
    annualSpend: yearlySpend(saved, facts),
  };
  const { currentNW, monthlyInvest, annualSpend, returnPct, inflationPct, swrPct } = inp;
  const set = (k: keyof FireInputs) => (v: number) => {
    const next = { ...saved, [k]: v, touched: [...new Set([...saved.touched, k])] };
    setSaved(next); saveFire(next);
  };
  const reset = () => { const next = { ...FIRE_DEFAULTS, touched: [] }; setSaved(next); saveFire(next); };

  const calc = useMemo(() => {
    const realReturn = (1 + inp.returnPct / 100) / (1 + inp.inflationPct / 100) - 1;
    const fireNumber = inp.annualSpend / (inp.swrPct / 100);
    const leanFire = (inp.annualSpend * 0.7) / (inp.swrPct / 100);
    const fatFire = (inp.annualSpend * 2) / (inp.swrPct / 100);

    // Coast FIRE: the amount that grows to fireNumber by age 65 with zero new contributions
    const yearsTo65 = Math.max(0, 65 - age);
    const coastNumber = fireNumber / Math.pow(1 + realReturn, yearsTo65);

    const data: { age: number; nw: number; contributions: number }[] = [];
    let nw = inp.currentNW;
    let contributed = inp.currentNW;
    let fireAge: number | null = null;
    let leanAge: number | null = null;
    // Monthly compounding with monthly deposits (matches Money Lab and how accounts actually grow).
    const rm = Math.pow(1 + realReturn, 1 / 12) - 1;
    for (let m = 0; m <= 45 * 12; m++) {
      if (m % 12 === 0) data.push({ age: age + m / 12, nw: Math.round(nw), contributions: Math.round(contributed) });
      if (fireAge === null && nw >= fireNumber) fireAge = Math.round(age + m / 12);
      if (leanAge === null && nw >= leanFire) leanAge = Math.round(age + m / 12);
      nw = nw * (1 + rm) + inp.monthlyInvest;
      contributed += inp.monthlyInvest;
    }
    const coastReached = inp.currentNW >= coastNumber;
    return { realReturn, fireNumber, leanFire, fatFire, coastNumber, coastReached, fireAge, leanAge, data };
  }, [currentNW, monthlyInvest, annualSpend, returnPct, inflationPct, swrPct, age]); // eslint-disable-line react-hooks/exhaustive-deps

  const yearsAway = calc.fireAge !== null ? calc.fireAge - age : null;
  const progress = Math.min(100, (inp.currentNW / calc.fireNumber) * 100);

  return (
    <section className="panel flex flex-col">
      <div className="panel-head">
        <span className="panel-title"><Flame size={14} />When could you stop working?</span>
        <span className="text-note text-dim">
          After inflation
        </span>
      </div>

      {/* The answer first */}
      <div className="px-4 pt-4 pb-4">
        <div className="text-note text-dim">You could stop working at</div>
        <div className="font-display text-[34px] leading-tight text-txt tabular-nums">
          {calc.fireAge !== null ? calc.fireAge : `${age + 45} or later`}
          {yearsAway !== null && <span className="ml-2 text-title text-dim font-normal">{yearsAway <= 0 ? "now" : `in ${yearsAway} year${yearsAway === 1 ? "" : "s"}`}</span>}
        </div>
        <div className="mt-3 h-2 rounded-full bg-edge overflow-hidden" role="img" aria-label={`${progress.toFixed(0)}% of the way there`}>
          <div className="h-full rounded-full bg-up transition-all" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-note text-dim tabular-nums">
          <span>{fmtUsd(inp.currentNW)} today</span>
          <span>{progress.toFixed(0)}% of {fmtUsd(calc.fireNumber)}</span>
        </div>
      </div>
      <div className="border-t border-edge">
        <StatRow>
          <StatTile label="Enough to stop" value={fmtUsd(calc.fireNumber)} note="living the same" />
          <StatTile label="Lean" value={fmtUsd(calc.leanFire)} note="spending 30% less" />
          <StatTile label="Fat" value={fmtUsd(calc.fatFire)} note="spending double" />
          <StatTile label="Coast" value={calc.coastReached ? "Reached" : fmtUsd(calc.coastNumber)} tone={calc.coastReached ? "up" : undefined} note="then stop adding" />
        </StatRow>
      </div>

      {/* Projection chart */}
      <div className="h-60 px-2 pt-4">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={calc.data} margin={{ top: 20, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="fireFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-up)" stopOpacity={0.4} />
                <stop offset="100%" stopColor="var(--color-up)" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="contribFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-amber)" stopOpacity={0.25} />
                <stop offset="100%" stopColor="var(--color-amber)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--color-edge)" vertical={false} />
            <XAxis dataKey="age" stroke="var(--color-faint)" fontSize={12} tickLine={false} axisLine={false} minTickGap={28} />
            <YAxis stroke="var(--color-faint)" fontSize={12} tickLine={false} axisLine={false} width={48} tickCount={4}
                   tickFormatter={short} />
            <Tooltip
              contentStyle={{ background: "var(--color-bg)", border: "1px solid var(--color-edge2)", borderRadius: 10, fontSize: 13 }}
              labelFormatter={(a) => `Age ${a}`}
              formatter={(v, name) => [fmtUsd(Number(v)), name === "nw" ? "Net worth (real $)" : "Contributions"]}
            />
            <ReferenceLine y={calc.fireNumber} stroke="var(--color-dim)" strokeDasharray="6 4"
                           label={{ value: "Enough to stop", fill: "var(--color-dim)", fontSize: 12, position: "insideTopLeft" }} />
            {calc.fireAge !== null && (
              <ReferenceLine x={calc.fireAge} stroke="var(--color-dim)" strokeDasharray="2 4"
                             label={{ value: `Age ${calc.fireAge}`, fill: "var(--color-txt)", fontSize: 12, position: "top" }} />
            )}
            <Area type="monotone" dataKey="contributions" stroke="var(--color-amber)" strokeWidth={2} fill="url(#contribFill)" />
            <Area type="monotone" dataKey="nw" stroke="var(--color-up)" strokeWidth={2} fill="url(#fireFill)" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="px-4 pt-2 pb-4 flex flex-wrap gap-x-5 gap-y-1 text-note text-dim">
        <span className="inline-flex items-center gap-2"><span className="w-3 h-[3px] rounded bg-up" aria-hidden />Net worth, in today&apos;s dollars</span>
        <span className="inline-flex items-center gap-2"><span className="w-3 h-[3px] rounded bg-amber" aria-hidden />What you put in</span>
      </div>

      {/* Inputs */}
      <div className="flex items-center justify-between gap-3 px-4 min-h-12 border-t border-edge">
        <p className="text-note text-dim leading-snug py-2">
          {saved.touched.length ? "You changed some of these." : facts?.spending.amount
            ? `Filled in from your real numbers. ${facts.spending.from === "you" ? "Spending is the figure you gave." : facts.spending.months === 1 ? "Spending is last month's." : `Spending is the average of your last ${facts.spending.months} months.`}`
            : "Move these to match your life."}
        </p>
        {saved.touched.length > 0 && <button type="button" className="shrink-0 min-h-10 px-2 -mr-2 text-body font-semibold text-up rounded focus-visible:outline-2 focus-visible:outline-up" onClick={reset}>Use my numbers</button>}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 p-4 border-t border-edge">
        <Slider label="Net worth today" value={inp.currentNW} min={0} max={1_000_000} step={1000}
                fmt={fmtUsd} onChange={set("currentNW")} />
        <Slider label="Age" value={age} min={16} max={60} step={1}
                fmt={(v) => `${v}`} onChange={setAge} />
        <Slider label="Invested each month" value={inp.monthlyInvest} min={0} max={15000} step={100}
                fmt={fmtUsd} onChange={set("monthlyInvest")} />
        <Slider label="Spending each year" value={inp.annualSpend} min={15000} max={250000} step={1000}
                fmt={fmtUsd} onChange={set("annualSpend")} />
        <Slider label="Yearly growth" value={inp.returnPct} min={3} max={15} step={0.5}
                fmt={(v) => `${v}%`} onChange={set("returnPct")} />
        <Slider label="Inflation" value={inp.inflationPct} min={0} max={8} step={0.5}
                fmt={(v) => `${v}%`} onChange={set("inflationPct")} />
        <div className="sm:col-span-2">
          <Slider label="Taken out each year once you stop" value={inp.swrPct} min={2.5} max={6} step={0.25}
                  fmt={(v) => `${v}%`} onChange={set("swrPct")} />
        </div>
      </div>
    </section>
  );
}
