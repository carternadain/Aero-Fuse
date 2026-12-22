"use client";

// In-app replacements for window.prompt / window.confirm. Browser dialogs are
// silently blocked in some contexts (installed home-screen apps, embedded
// browsers), which made "tap to edit" look broken. Mount <DialogHost /> once.

import { useEffect, useRef, useState } from "react";
import { Sheet, SheetActions } from "./ui";

type Req =
  | { kind: "text"; message: string; initial: string; resolve: (v: string | null) => void }
  | { kind: "confirm"; message: string; danger: boolean; yes: string; resolve: (v: boolean) => void };

let push: ((r: Req) => void) | null = null;

export function askText(message: string, initial = ""): Promise<string | null> {
  return new Promise((resolve) => {
    if (!push) return resolve(window.prompt(message, initial));
    push({ kind: "text", message, initial, resolve });
  });
}

/** `yes` names the action on the button: "Delete", "Remove", "Close". */
export function askConfirm(message: string, danger = true, yes = danger ? "Delete" : "Yes"): Promise<boolean> {
  return new Promise((resolve) => {
    if (!push) return resolve(window.confirm(message));
    push({ kind: "confirm", message, danger, yes, resolve });
  });
}

export default function DialogHost() {
  const [req, setReq] = useState<Req | null>(null);
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    push = (r) => {
      setReq(r);
      if (r.kind === "text") setText(r.initial);
    };
    return () => { push = null; };
  }, []);

  useEffect(() => {
    if (req?.kind === "text") setTimeout(() => inputRef.current?.select(), 0);
  }, [req]);

  if (!req) return null;

  const close = (ok: boolean) => {
    if (req.kind === "text") req.resolve(ok ? text : null);
    else req.resolve(ok);
    setReq(null);
  };

  if (req.kind === "text") return (
    <Sheet title={req.message} onClose={() => close(false)}>
      <form className="sheet-form" onSubmit={(e) => { e.preventDefault(); close(true); }}>
        <input ref={inputRef} autoFocus aria-label={req.message} className="field tabular-nums !text-[22px] !py-2.5 font-display" value={text}
               inputMode="decimal" enterKeyHint="done" autoComplete="off" onChange={(e) => setText(e.target.value)} />
        <SheetActions submit="Save changes" />
      </form>
    </Sheet>
  );

  return (
    <div className="sheet-back fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/55 p-3"
         onMouseDown={(e) => { if (e.target === e.currentTarget) close(false); }}>
      <form
        role="alertdialog" aria-modal="true" aria-labelledby="dialog-msg"
        className="panel w-full max-w-sm p-4 space-y-3 mb-[env(safe-area-inset-bottom)]"
        onSubmit={(e) => { e.preventDefault(); close(true); }}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(false); } }}
      >
        <p id="dialog-msg" className="text-head text-txt leading-snug">{req.message}</p>
        <div className="flex gap-2">
          <button type="button" className="btn btn-lg flex-1" onClick={() => close(false)}>Cancel</button>
          <button type="submit" autoFocus className={`btn btn-lg flex-1 ${req.danger ? "btn-danger" : "btn-primary"}`}>
            {req.yes}
          </button>
        </div>
      </form>
    </div>
  );
}
