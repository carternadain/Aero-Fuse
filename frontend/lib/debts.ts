export interface Debt { id: number; name: string; category: string; balance: number; rate: number | null; payment: number }

export interface Payoff {
  months: number | null;                 // until every debt is gone, null when that never happens
  interest: number;                      // paid along the way (only meaningful when months isn't null)
  owed: number[];                        // total still owed at the end of each month, starting today
  gone: Record<number, number | null>;   // per debt: the month it reaches zero
}

const CAP = 600; // fifty years: past that, call it never

export const monthlyInterest = (d: Pick<Debt, "balance" | "rate">) => (d.balance * (d.rate ?? 0)) / 1200;

/**
 * Month by month until it's all paid. Every debt gets its own payment. With `extra`, that money goes to the
 * highest rate first, and once a debt is gone its payment moves on to the next one too.
 */
export function payOff(debts: Debt[], extra = 0): Payoff {
  const left = debts.map((d) => ({ ...d }));
  const order = [...left].sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0) || a.balance - b.balance);
  const gone: Payoff["gone"] = Object.fromEntries(debts.map((d) => [d.id, d.balance > 0.005 ? null : 0]));
  const sum = () => left.reduce((t, d) => t + d.balance, 0);
  const owed = [sum()];
  let interest = 0, m = 0;
  while (owed[m] > 0.005 && m < CAP) {
    m++;
    let spare = extra;
    for (const d of left) {
      const i = monthlyInterest(d);
      interest += i; d.balance += i;
      const pay = Math.min(d.payment, d.balance);
      d.balance -= pay;
      if (extra > 0) spare += d.payment - pay;
    }
    for (const d of order) { const pay = Math.min(spare, d.balance); d.balance -= pay; spare -= pay; }
    for (const d of left) if (d.balance <= 0.005) { d.balance = 0; gone[d.id] ??= m; }
    owed.push(sum());
  }
  return { months: owed[m] <= 0.005 ? m : null, interest, owed, gone };
}

/** "Mar 2029", that many months from now */
export function monthFromNow(n: number, now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth() + n, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

export function spanWords(months: number): string {
  if (months < 24) return `${months} month${months === 1 ? "" : "s"}`;
  const y = Math.floor(months / 12), m = months % 12;
  return `${y} years${m ? ` and ${m} month${m === 1 ? "" : "s"}` : ""}`;
}
