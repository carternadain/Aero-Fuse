"use client";

// The shared controls every screen uses, so the same job looks and works the same everywhere:
//   Sheet + SheetActions   anything you add or edit opens here (never inline in the page)
//   Seg                    pick one of a few (compact in a card header)
//   Toggle                 on / off
//   RefreshButton          reload a card, always the last control in its header
//   MoreButton             "Show all 24" / "Show less" at the end of a long list
//   Empty                  nothing here yet, or it failed to load
//   Disclosure             the arrow on a row that opens in place (right = closed, down = open)
//   CardBoundary           one card that crashes shows a note instead of taking the whole screen down

import { Component, useEffect, useId, useRef, type ErrorInfo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Loader2, RefreshCw, X } from "lucide-react";
import { haptic } from "@/lib/bus";
import { askConfirm } from "./DialogHost";
import Glide from "./Glide";

// ── Sheets ──

const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** Buttons that sit next to a sheet's close button. */
export const SHEET_BTN = "size-10 !m-0 shrink-0 flex items-center justify-center rounded-full text-dim hover:text-txt hover:bg-panel2 focus-visible:outline-2 focus-visible:outline-cyan";

const openSheets: HTMLElement[] = []; // the last one is on top, and only that one listens to the keyboard

/**
 * Bottom sheet on phones, centered card on desktop. Put a <form className="sheet-form"> or `.sheet-body` inside.
 * `tall` fills the phone screen (a ticker, a long list). `sub` sits under the title, `actions` beside the close button.
 */
export function Sheet({ title, sub, actions, onClose, children, wide, tall }: {
  title: string; sub?: React.ReactNode; actions?: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean; tall?: boolean;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const me = box.current!;
    openSheets.push(me);
    if (!box.current?.contains(opener)) box.current?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (openSheets[openSheets.length - 1] !== me || document.querySelector('[role="alertdialog"]')) return;
      if (e.key === "Escape") { closeRef.current(); return; }
      if (e.key !== "Tab" || !box.current?.contains(document.activeElement)) return;
      const els = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent);
      const first = els[0], last = els[els.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === box.current)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", k);
      openSheets.splice(openSheets.indexOf(me), 1);
      document.body.style.overflow = prev;
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);
  // On <body>: a card or header with its own effects would trap a fixed pop-up inside itself
  return createPortal(
    <div className="sheet-back fixed inset-0 z-[85] bg-black/60 flex items-end sm:items-center justify-center"
         onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
           className={`bg-panel w-full ${tall ? "sm:max-w-xl max-sm:h-[92dvh]" : wide ? "sm:max-w-lg" : "sm:max-w-md"} max-h-[92dvh] rounded-t-2xl sm:rounded-2xl border border-edge overflow-y-auto overscroll-contain
                       outline-none pb-[max(16px,env(safe-area-inset-bottom))]`}>
        <div className="sticky top-0 z-10 bg-panel/95 backdrop-blur flex items-center px-4 pt-3 pb-2">
          <div className="flex-1 min-w-0">
            <h2 id={id} className="text-title font-bold text-txt">{title}</h2>
            {sub && <p className="text-note text-dim truncate">{sub}</p>}
          </div>
          {actions}
          <button type="button" className={`${SHEET_BTN} -mr-2`}
                  onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The end of every form in a sheet: what went wrong, the one main button, and Delete under it.
 * Delete asks first with `ask`, unless the caller offers Undo afterwards (leave `ask` out).
 */
export function SheetActions({ error, submit, busy = false, disabled = false, busyLabel = "Saving…", del }: {
  error?: string | null; submit: string; busy?: boolean; disabled?: boolean; busyLabel?: string;
  del?: { label: string; ask?: string; run: () => void };
}) {
  return (
    <div className="space-y-2 pt-1">
      <FieldError msg={error} />
      <button type="submit" disabled={busy || disabled} className="btn btn-primary btn-lg w-full">{busy ? busyLabel : submit}</button>
      {del && (
        <button type="button" disabled={busy} className="btn btn-lg btn-quiet-danger w-full"
                onClick={async () => { if (!del.ask || (await askConfirm(del.ask))) del.run(); }}>
          {del.label}
        </button>
      )}
    </div>
  );
}

export function FieldError({ id, msg }: { id?: string; msg?: string | null }) {
  return msg ? <p id={id} role="alert" className="text-body leading-snug text-down">{msg}</p> : null;
}

// ── Choices ──

/** Pick one of a few. `compact` is for card headers; the full size is for forms. */
export function Seg<T extends string | number>({ value, options, onChange, label, compact = false, className = "" }: {
  value: T; options: readonly (readonly [T, React.ReactNode])[]; onChange: (v: T) => void; label: string; compact?: boolean; className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} data-noswipe
         className={`seg flex rounded-[10px] border border-edge2 bg-bg p-0.5 ${compact ? "w-fit" : ""} ${className}`}>
      {options.map(([v, l]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v}
                onClick={() => { if (value !== v) { haptic(); onChange(v); } }}
                className={`${compact ? "flex-auto" : "flex-1 min-w-0"} rounded-lg whitespace-nowrap font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-cyan ${
                  compact ? "min-h-7 px-2.5 text-note" : "min-h-10 px-1 text-body"} ${value === v ? "text-txt" : "text-dim hover:text-txt"}`}>
          {l}
        </button>
      ))}
      <Glide className="rounded-lg bg-panel2 shadow-sm" />
    </div>
  );
}

export function Toggle({ label, sub, checked, onChange }: { label: string; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => { haptic(); onChange(!checked); }}
            className="w-full min-h-12 flex items-center gap-3 text-left rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan">
      <span className="flex-1 min-w-0">
        <span className="block text-head text-txt">{label}</span>
        {sub && <span className="block text-note text-dim leading-snug">{sub}</span>}
      </span>
      <span aria-hidden className={`relative w-[46px] h-7 rounded-full shrink-0 transition-colors ${checked ? "bg-up" : "bg-edge2"}`}>
        <span className={`absolute top-0.5 left-0.5 size-6 rounded-full bg-knob shadow transition-transform motion-reduce:transition-none ${checked ? "translate-x-[18px]" : ""}`} />
      </span>
    </button>
  );
}

// ── Cards and lists ──

export function RefreshButton({ onClick, busy, what }: { onClick: () => void; busy: boolean; what: string }) {
  return (
    <button type="button" className="btn btn-icon" onClick={onClick} disabled={busy} title="Refresh" aria-label={`Refresh ${what}`}>
      <RefreshCw size={14} className={busy ? "animate-spin" : ""} aria-hidden />
    </button>
  );
}

export function MoreButton({ open, more, less = "Show less", onClick }: { open: boolean; more: string; less?: string; onClick: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={() => { haptic(); onClick(); }}
            className="w-full min-h-11 flex items-center justify-center gap-1.5 border-t border-edge text-body font-semibold text-up hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
      {open ? less : more}
      <ChevronDown size={15} aria-hidden className={`motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/** Says what goes here and, when there is one, the button that gets you there. `retry` is for a failed load. */
export function Empty({ children, action, retry }: {
  children: React.ReactNode; action?: { label: React.ReactNode; onClick: () => void }; retry?: () => void;
}) {
  const a = retry ? { label: "Try again", onClick: retry } : action;
  return (
    <div className="px-4 py-6 flex flex-col items-center gap-3 text-center">
      <p className="max-w-sm text-body text-dim leading-relaxed text-pretty">{children}</p>
      {a && <button type="button" className={`btn ${retry ? "" : "btn-primary"}`} onClick={a.onClick}>{a.label}</button>}
    </div>
  );
}

export function Disclosure({ open, className = "" }: { open: boolean; className?: string }) {
  return <ChevronRight size={16} aria-hidden className={`shrink-0 text-faint motion-safe:transition-transform ${open ? "rotate-90" : ""} ${className}`} />;
}

export function Spinner() {
  return <Loader2 size={15} className="animate-spin" aria-hidden />;
}

/** Catches a crash inside one card, so the rest of the screen keeps working. */
export class CardBoundary extends Component<{ name: string; children: ReactNode }, { broke: boolean }> {
  state = { broke: false };
  static getDerivedStateFromError() { return { broke: true }; }
  componentDidCatch(e: Error, info: ErrorInfo) { console.error(`[${this.props.name}]`, e, info.componentStack); }
  render() {
    if (!this.state.broke) return this.props.children;
    return (
      <div className="panel">
        <Empty retry={() => this.setState({ broke: false })}>The {this.props.name} hit a problem. The rest of the page still works.</Empty>
      </div>
    );
  }
}
