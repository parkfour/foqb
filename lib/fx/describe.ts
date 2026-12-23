import { formatMoney } from "@/lib/money";

// "€42.00 @ 1.08 → $45.36": what a line was in another currency. The
// currency is the line's own, or its account's for lines from before
// lines carried one. Null for a line with no foreign amount, or a
// revaluation (0 of the currency).
export function describeForeignLine(
  line: { foreign_currency?: string | null; foreign_amount?: number | string | null; exchange_rate?: number | string | null },
  accountCurrency: string | null | undefined,
  bookAmount: number,
  bookCurrency: string,
): string | null {
  const currency = line.foreign_currency ?? accountCurrency ?? null;
  const amount = Number(line.foreign_amount);
  if (!currency || line.foreign_amount === null || line.foreign_amount === undefined || !(amount > 0)) return null;
  const rate = line.exchange_rate ? Number(line.exchange_rate) : null;
  return `${formatMoney(amount, currency)}${rate ? ` @ ${rate}` : ""} → ${formatMoney(bookAmount, bookCurrency)}`;
}
