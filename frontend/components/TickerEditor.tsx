"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";

export default function TickerEditor({
  symbols,
  onSave,
}: {
  symbols: string[];
  onSave: (next: string[]) => void;
}) {
  const [adding, setAdding] = useState("");

  const add = () => {
    const t = adding.toUpperCase().trim();
    if (t && !symbols.includes(t)) onSave([...symbols, t]);
    setAdding("");
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 max-sm:gap-y-2.5">
      {symbols.map((s) => (
        <span
          key={s}
          className="inline-flex items-center gap-1 pl-3 pr-1 min-h-9 max-sm:min-h-10 max-sm:pr-3 max-sm:gap-3 rounded-full border border-edge2 text-note font-semibold text-txt"
        >
          {s}
          <button
            className="icon-btn"
            onClick={() => onSave(symbols.filter((x) => x !== s))}
            aria-label={`Remove ${s}`}
          >
            <X size={13} />
          </button>
        </span>
      ))}
      <div className="inline-flex items-center gap-1">
        <input
          className="field !w-32 uppercase placeholder:normal-case"
          placeholder="Add ticker" aria-label="Ticker to add" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="go"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button className="btn btn-icon" onClick={add} aria-label="Add ticker">
          <Plus size={16} />
        </button>
      </div>
    </div>
  );
}
