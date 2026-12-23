// Reports that cover a date range (start and end) rather than one as-of date.
export const RANGE_REPORTS: ReadonlySet<string> = new Set([
  "income-statement",
  "cash-flow-statement",
  "general-ledger",
  "income-statement-by-class",
  "tax-line-items",
  "sales-tax",
]);

// Reports that can be narrowed to the entries with one tag.
export const TAG_REPORTS: ReadonlySet<string> = new Set(["income-statement", "general-ledger"]);
