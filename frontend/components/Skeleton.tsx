/** Shimmering placeholder block (see .skeleton in globals.css). */
export default function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={`skeleton ${className}`} style={style} aria-hidden />;
}

/** Rows of a list that is still loading, sized like the real ones so nothing jumps when they land. */
export function SkeletonRows({ rows = 4, className = "h-11" }: { rows?: number; className?: string }) {
  return (
    <div className="p-3 space-y-2" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className={className} style={{ opacity: 1 - i * 0.18 }} />)}
    </div>
  );
}
