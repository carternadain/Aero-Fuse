"use client";

// Shared behaviour for every pop-up: anything whose backdrop has the class `sheet-back` animates
// closed, and on phones can be dragged down by its top edge. The components only render and
// unmount as usual. (Opening is plain CSS, see "Sheets" in globals.css.)

const LEAVE = 240; // ms, matches .is-leaving in globals.css
const GRAB = 72;   // px from the top of a sheet that starts a drag

export function registerSheets(): () => void {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const gone = new WeakSet<Node>();
  // A detached element forgets how far it was scrolled, so remember it while it is on the page.
  const scrolled = new WeakMap<Element, number>();
  const onScroll = (e: Event) => {
    const t = e.target;
    if (t instanceof Element && t.closest(".sheet-back")) scrolled.set(t, t.scrollTop);
  };

  /** React has let go of this element: put it back for a moment, inert, to play its exit. */
  const leave = (el: HTMLElement) => {
    gone.add(el);
    el.inert = true;
    el.setAttribute("aria-hidden", "true");
    el.querySelectorAll("[role],[id]").forEach((n) => { n.removeAttribute("role"); if (!n.closest("svg")) n.removeAttribute("id"); });
    el.classList.add("is-leaving");
    document.body.appendChild(el);
    [el, ...el.querySelectorAll("*")].forEach((n) => { const y = scrolled.get(n); if (y) n.scrollTop = y; });
    setTimeout(() => el.remove(), LEAVE);
  };
  let drag: { back: HTMLElement; panel: HTMLElement; y: number; t: number; dy: number } | null = null;
  const start = (e: TouchEvent) => {
    drag = null;
    const t = e.target as Element;
    const back = t.closest<HTMLElement>(".sheet-back.items-end");
    const panel = back?.firstElementChild as HTMLElement | null;
    if (!back || !panel || e.touches.length !== 1 || window.innerWidth >= 640) return;
    if (t.closest("button, a, input, select, textarea, [data-noswipe]")) return;
    const y = e.touches[0].clientY;
    if (y - panel.getBoundingClientRect().top > GRAB) return;
    drag = { back, panel, y, t: Date.now(), dy: 0 };
  };
  const move = (e: TouchEvent) => {
    if (!drag) return;
    drag.dy = Math.max(0, e.touches[0].clientY - drag.y);
    if (e.cancelable) e.preventDefault();
    drag.panel.style.transition = "none";
    drag.panel.style.translate = `0 ${drag.dy}px`;
  };
  const end = () => {
    const d = drag;
    drag = null;
    if (!d || !d.dy) return;
    const flick = d.dy > 24 && d.dy / (Date.now() - d.t) > 0.5;
    // Same path as tapping outside, so a sheet with unsaved changes still gets to ask first
    if (d.dy > 110 || flick) d.back.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    requestAnimationFrame(() => {
      if (!d.back.isConnected || d.back.classList.contains("is-leaving")) return;
      d.panel.style.transition = "translate 0.3s cubic-bezier(0.2, 0.9, 0.25, 1)";
      d.panel.style.translate = "";
    });
  };
  // Listen on each backdrop rather than the document, so scrolling the page never waits on `move`.
  const arrive = (el: HTMLElement) => {
    el.addEventListener("scroll", onScroll, { capture: true, passive: true });
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
  };

  const mo = new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (!(n instanceof HTMLElement) || gone.has(n)) continue;
        if (n.matches(".sheet-back")) arrive(n);
        else n.querySelectorAll<HTMLElement>(".sheet-back").forEach(arrive);
      }
      if (reduce.matches) continue;
      for (const n of m.removedNodes) {
        if (n instanceof HTMLElement && !n.isConnected && !gone.has(n) && n.matches(".sheet-back, .toast-pill")) leave(n);
      }
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });
  return () => mo.disconnect();
}
