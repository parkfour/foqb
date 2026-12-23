import { FREQUENCIES, type Frequency } from "@/lib/recurring/schedule";

// A recurring journal entry as the form edits it, and its checks.

export interface RecurringLineInput {
  account_id: string;
  description: string;
  debit: number;
  credit: number;
}

export interface RecurringEntryInput {
  id?: string;
  name: string;
  memo: string;
  frequency: Frequency;
  next_date: string;
  end_date: string | null;
  auto_post: boolean;
  lines: RecurringLineInput[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = (n: number) => Math.round(n * 100);

export function validateRecurringEntry(input: RecurringEntryInput): string | null {
  if (!input.name.trim() || input.name.length > 100) return "Give it a name (up to 100 characters)";
  if (!FREQUENCIES.includes(input.frequency)) return "Choose how often";
  if (!DATE.test(input.next_date)) return "Choose the first date";
  if (input.end_date && (!DATE.test(input.end_date) || input.end_date < input.next_date)) return "The end date must come after the first date";
  const lines = input.lines.filter((l) => l.account_id || l.debit || l.credit);
  if (lines.length < 2) return "An entry needs at least two lines";
  for (const l of lines) {
    if (!l.account_id) return "Choose an account on each line";
    if (!(l.debit >= 0 && l.credit >= 0) || (l.debit > 0) === (l.credit > 0)) return "Each line is a debit or a credit, not both";
  }
  const debits = lines.reduce((s, l) => s + cents(l.debit), 0);
  const credits = lines.reduce((s, l) => s + cents(l.credit), 0);
  if (debits !== credits) return "Debits and credits must be equal";
  return null;
}

