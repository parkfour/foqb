// An invoice's or bill's currency, when it isn't the book's: the code and
// the rate (book currency per unit). Its amounts stay in the book's
// currency at that rate; the foreign figures are worked out for display
// and for payments in that currency.

export interface DocumentCurrency {
  currency: string | null;
  exchange_rate: number | null;
}

export function parseDocumentCurrency(
  input: { currency?: unknown; exchange_rate?: unknown },
  bookCurrency: string,
): DocumentCurrency | { error: string } {
  const code = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  if (!code || code === bookCurrency) return { currency: null, exchange_rate: null };
  if (!/^[A-Z]{3}$/.test(code)) return { error: "A currency is a three-letter code, like EUR" };
  const rate = Number(input.exchange_rate);
  if (!Number.isFinite(rate) || rate <= 0) return { error: `Give the exchange rate: ${bookCurrency} per ${code}` };
  return { currency: code, exchange_rate: rate };
}

// What a book-currency amount is in the document's currency.
export function toDocumentCurrency(amount: number, rate: number): number {
  return Math.round((amount / rate) * 100) / 100;
}
