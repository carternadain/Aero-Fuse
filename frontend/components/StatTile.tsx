/** One number with its name, and a row of them split by hairlines (Bot tab, budgets, bills, FIRE). */
type Tone = "up" | "down" | "amber";
const TONE: Record<Tone, string> = { up: "text-up", down: "text-down", amber: "text-amber" };

export default function StatTile({ label, value, tone, note }: {
  label: React.ReactNode; value: React.ReactNode; tone?: Tone; note?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0 px-4 py-3 bg-panel">
      <span className="text-note text-dim truncate">{label}</span>
      <span className={`text-title font-semibold leading-tight tabular-nums truncate ${tone ? TONE[tone] : "text-txt"}`}>{value}</span>
      {note && <span className="text-note text-faint truncate">{note}</span>}
    </div>
  );
}

/** Even grid with hairline gaps. An odd one out takes the full width on a phone. */
export function StatRow({ children, className = "sm:grid-cols-4" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`grid grid-cols-2 gap-px bg-edge border-b border-edge max-sm:[&>:first-child:nth-last-child(odd)]:col-span-2 ${className}`}>
      {children}
    </div>
  );
}
