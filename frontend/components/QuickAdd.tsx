"use client";

// One button for the things you do most: log what you spent, a paycheck, a buy or sell, or money you moved.
// It opens from anywhere (the + in the tab bar, "Add" in the header) and never leaves the screen you were on.

import { useEffect, useState } from "react";
import { ArrowLeftRight, CircleHelp, ListChecks, Minus, Plus, TrendingUp, type LucideIcon } from "lucide-react";
import { api } from "@/lib/api";
import { accountsChanged, budgetChanged, haptic, on, openBalances, openHoldings, toast, type QuickKind } from "@/lib/bus";
import { refreshLive } from "@/lib/live";
import Afford from "./Afford";
import { EntrySheet, MoveSheet } from "./Cash";
import type { CashPayload } from "./cashShared";
import { Sheet } from "./ui";

const CHOICES: { k: QuickKind; label: string; sub: string; icon: LucideIcon }[] = [
  { k: "spent", label: "I spent money", sub: "Comes out of your cash and budget", icon: Minus },
  { k: "paid", label: "I got paid", sub: "Goes into your cash", icon: Plus },
  { k: "trade", label: "I bought or sold", sub: "Updates your shares and cost", icon: TrendingUp },
  { k: "move", label: "I moved money", sub: "Between two of your accounts", icon: ArrowLeftRight },
  { k: "balances", label: "My balances changed", sub: "Check every account you enter by hand", icon: ListChecks },
  { k: "afford", label: "Can I afford it?", sub: "See what a purchase does to your cash", icon: CircleHelp },
];

export default function QuickAdd() {
  const [step, setStep] = useState<"menu" | QuickKind | null>(null);
  const [cash, setCash] = useState<CashPayload | null>(null);
  useEffect(() => on<QuickKind | null>("app:quick", (k) => pick(k ?? "menu")), []);

  const pick = (k: "menu" | QuickKind) => {
    haptic();
    if (k === "trade") { setStep(null); openHoldings(); return; }
    if (k === "balances") { setStep(null); openBalances(); return; }
    if (k !== "spent" && k !== "paid" && k !== "move") { setStep(k); return; }
    api.get<CashPayload>("/api/cash").then((c) => {
      if (k === "move" && c.accounts.filter((a) => a.kind === "asset").length < 2) { toast("Add a second account first, then you can move money."); return; }
      setCash(c); setStep(k);
    }).catch(() => toast("Couldn't load your cash. Try again."));
  };
  const close = () => setStep(null);
  const done = (msg: string) => { haptic(); close(); toast(msg); budgetChanged(); accountsChanged(); refreshLive(); };

  if (step === "afford") return <Afford onClose={close} />;
  if (cash && (step === "spent" || step === "paid")) return <EntrySheet mode={step} d={cash} onClose={close} onDone={done} />;
  if (cash && step === "move") return <MoveSheet d={cash} onClose={close} onDone={(_, msg) => done(msg)} />;
  if (step !== "menu") return null;
  return (
    <Sheet title="What happened?" onClose={close}>
      <div className="px-2">
        {CHOICES.map(({ k, label, sub, icon: Icon }) => (
          <button key={k} type="button" onClick={() => pick(k)}
                  className={`w-full min-h-[60px] flex items-center gap-4 px-3 rounded-xl text-left hover:bg-panel2 active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan ${k === "afford" ? "mt-2 border-t border-edge rounded-t-none pt-1" : ""}`}>
            <Icon size={20} className="shrink-0 text-dim" aria-hidden />
            <span className="min-w-0">
              <span className="block text-[17px] font-semibold text-txt leading-tight">{label}</span>
              <span className="block text-note text-dim mt-0.5">{sub}</span>
            </span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
