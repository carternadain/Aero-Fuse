"use client";

// The app's dropdown. Takes <option> children like a native <select>, but opens a list that matches the
// rest of the app: roomy rows, a check on the current choice, type to jump, and full keyboard support.
// The list is drawn on <body> so a card or sheet can't cut it off, and focus stays on the button.

import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { haptic } from "@/lib/bus";

interface Item { value: string; text: string; disabled: boolean }

const textOf = (n: React.ReactNode): string => Children.toArray(n).map((c) =>
  typeof c === "string" || typeof c === "number" ? String(c)
    : isValidElement<{ children?: React.ReactNode }>(c) ? textOf(c.props.children) : "").join("");

function itemsOf(children: React.ReactNode): Item[] {
  return Children.toArray(children).flatMap((c): Item[] => {
    if (!isValidElement<{ value?: string | number; children?: React.ReactNode; disabled?: boolean }>(c)) return [];
    if (c.type === Fragment) return itemsOf(c.props.children);
    const text = textOf(c.props.children);
    return [{ value: String(c.props.value ?? text), text, disabled: !!c.props.disabled }];
  });
}

const GAP = 6, EDGE = 8, MAX_H = 320;

export default function Select({ value, onChange, children, className = "field", disabled, ...rest }: {
  value: string | number; onChange: (v: string) => void; children: React.ReactNode; className?: string; disabled?: boolean;
  id?: string; "aria-label"?: string; "aria-invalid"?: boolean; "aria-describedby"?: string;
}) {
  const items = useMemo(() => itemsOf(children), [children]);
  const at = items.findIndex((i) => i.value === String(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [box, setBox] = useState<React.CSSProperties | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", when: 0 });
  const id = useId();

  const show = () => { if (!disabled) { setActive(Math.max(0, at)); setOpen(true); } };
  const pick = (i: number) => {
    const it = items[i];
    if (!it || it.disabled) return;
    setOpen(false);
    if (it.value !== String(value)) { haptic(); onChange(it.value); }
  };

  // Under the button, or above it when there's more room there
  useLayoutEffect(() => {
    if (!open) { setBox(null); return; }
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      if (r.bottom < 0 || r.top > vh) { setOpen(false); return; }
      const below = vh - r.bottom - GAP - EDGE, above = r.top - GAP - EDGE;
      const up = below < Math.min(MAX_H, items.length * 44 + 10) && above > below;
      const width = Math.min(Math.max(r.width, 176), window.innerWidth - EDGE * 2);
      setBox({
        left: Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE)), width, maxHeight: Math.min(MAX_H, up ? above : below),
        ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
      });
    };
    place();
    const away = (e: Event) => { if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", away, true);
    };
  }, [open, items.length]);

  // Keep the highlighted row in view, without scrolling the page behind
  useEffect(() => {
    const ul = list.current, li = ul?.children[active] as HTMLElement | undefined;
    if (!open || !box || !ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop - 5;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight + 5;
  }, [active, open, box]);

  const move = (from: number, step: 1 | -1) => {
    let i = from;
    while (items[i]?.disabled) i += step;
    if (items[i]) setActive(i);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    if (e.key === "Tab") { setOpen(false); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }  // closes the list, not the sheet under it
    if (e.key === "Enter" || (e.key === " " && Date.now() - typed.current.when > 700)) { e.preventDefault(); pick(active); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); move(active + 1, 1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); move(active - 1, -1); return; }
    if (e.key === "Home") { e.preventDefault(); move(0, 1); return; }
    if (e.key === "End") { e.preventDefault(); move(items.length - 1, -1); return; }
    if (e.key.length === 1) {
      e.preventDefault();
      const now = Date.now();
      typed.current = { text: (now - typed.current.when > 700 ? "" : typed.current.text) + e.key.toLowerCase(), when: now };
      const hit = items.findIndex((i) => !i.disabled && i.text.toLowerCase().startsWith(typed.current.text));
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <>
      <button {...rest} ref={btn} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
              aria-activedescendant={open ? `${id}-${active}` : undefined} disabled={disabled}
              onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey} onBlur={() => setOpen(false)}
              className={`select ${className}`}>
        <span className="truncate">{items[at]?.text ?? ""}</span>
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-dim motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && box && createPortal(
        <ul ref={list} id={id} role="listbox" style={box} data-noswipe
            onMouseDown={(e) => e.preventDefault()} /* the button keeps focus */
            className="select-list fixed z-[95] overflow-y-auto overscroll-contain rounded-xl border border-edge2 bg-panel p-[5px] shadow-2xl">
          {items.map((it, i) => (
            <li key={`${it.value}-${i}`} id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={it.disabled || undefined}
                onClick={() => pick(i)} onPointerMove={(e) => { if (e.pointerType === "mouse" && !it.disabled) setActive(i); }}
                className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-body leading-snug pointer-coarse:min-h-11 ${
                  i === active ? "bg-panel2 text-txt" : i === at ? "text-txt" : "text-dim"} ${i === at ? "font-semibold" : ""} ${it.disabled ? "opacity-50" : ""}`}>
              <span className="min-w-0 flex-1 break-words">{it.text}</span>
              {i === at && <Check size={16} aria-hidden className="shrink-0 text-up" />}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </>
  );
}
