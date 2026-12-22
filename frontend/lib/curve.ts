// A smooth line through evenly spaced points that never overshoots them (monotone cubic,
// the same curve d3 calls curveMonotoneX), as an SVG path.

/** `ys` are already in drawing units; point i sits at x = i * dx. */
export function smoothPath(ys: number[], dx: number): string {
  const n = ys.length;
  if (n < 2) return "";
  const f = (v: number) => +v.toFixed(2);
  const s = Array.from({ length: n - 1 }, (_, i) => (ys[i + 1] - ys[i]) / dx);
  const inner = (i: number) => {
    const a = s[i - 1], b = s[i];
    return (Math.sign(a) + Math.sign(b)) * Math.min(Math.abs(a), Math.abs(b), Math.abs(a + b) / 4) || 0;
  };
  const t = ys.map((_, i) => (i > 0 && i < n - 1 ? inner(i) : 0));
  t[0] = n > 2 ? (3 * s[0] - t[1]) / 2 : s[0];
  t[n - 1] = n > 2 ? (3 * s[n - 2] - t[n - 2]) / 2 : s[0];
  let d = `M0 ${f(ys[0])}`;
  for (let i = 1; i < n; i++) {
    d += `C${f((i - 1) * dx + dx / 3)} ${f(ys[i - 1] + (t[i - 1] * dx) / 3)} ${f(i * dx - dx / 3)} ${f(ys[i] - (t[i] * dx) / 3)} ${f(i * dx)} ${f(ys[i])}`;
  }
  return d;
}
