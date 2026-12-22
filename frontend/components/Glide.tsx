"use client";

import { useLayoutEffect, useRef } from "react";

const ON = [
  '[aria-selected="true"]', '[aria-pressed="true"]', '[aria-checked="true"]', '[aria-current="page"]',
].map((s) => `:scope > ${s}`).join(",");

/**
 * The highlight behind the chosen button in a row of them. Put it last inside the row: it finds the
 * button that is on (by its aria state) and slides there when the choice changes, so the buttons
 * themselves need no background. A `data-glide-mark` inside the button narrows it to that element.
 */
export default function Glide({ className = "rounded-[7px] bg-panel2 shadow-sm" }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    row.dataset.glide = "";
    let shown = false;
    const place = () => {
      const on = row.querySelector<HTMLElement>(ON);
      const mark = on?.querySelector<HTMLElement>("[data-glide-mark]") ?? on;
      if (!mark || !mark.offsetWidth) { el.style.opacity = "0"; shown = false; return; }
      // offsets rather than rects, so a button that is mid-press doesn't skew the result
      let x = 0, y = 0;
      for (let n: HTMLElement | null = mark; n && n !== row; n = n.offsetParent as HTMLElement | null) { x += n.offsetLeft; y += n.offsetTop; }
      if (!shown) el.style.transition = "none"; // first placement: appear, don't fly in
      el.style.translate = `${x}px ${y}px`;
      el.style.width = `${mark.offsetWidth}px`;
      el.style.height = `${mark.offsetHeight}px`;
      el.style.opacity = "1";
      if (!shown) { void el.offsetWidth; el.style.transition = ""; shown = true; }
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(row, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "aria-pressed", "aria-checked", "aria-current"] });
    const ro = new ResizeObserver(place);
    ro.observe(row);
    return () => { mo.disconnect(); ro.disconnect(); delete row.dataset.glide; };
  }, []);

  return <span ref={ref} aria-hidden="true" className={`glide ${className}`} />;
}
