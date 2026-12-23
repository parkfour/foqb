// Dates on a schedule. A monthly (or quarterly, yearly) schedule keeps to
// its anchor day: on the 31st it falls on the last day of a shorter month,
// then back on the 31st. Semimonthly is twice a month, the anchor day and
// fifteen days from it (the 1st and 16th, the 15th and 30th: the 30th
// becomes the 28th in February).

export const FREQUENCIES = ["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: "Weekly",
  biweekly: "Every two weeks",
  semimonthly: "Twice a month",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

const MONTHS: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, yearly: 12 };

const daysIn = (year: number, month0: number) => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

function onDay(year: number, month0: number, day: number): string {
  const y = year + Math.floor(month0 / 12);
  const m = ((month0 % 12) + 12) % 12;
  return new Date(Date.UTC(y, m, Math.min(day, daysIn(y, m)))).toISOString().slice(0, 10);
}

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split("-").map(Number);
  return [y, m - 1, d];
}

// The two days of a semimonthly schedule, earlier first.
export function semimonthlyDays(anchorDay: number): [number, number] {
  return anchorDay <= 16 ? [anchorDay, anchorDay + 15] : [anchorDay - 15, anchorDay];
}

// The date after `current` on the schedule.
export function nextOccurrence(current: string, frequency: Frequency, anchorDay: number): string {
  const [y, m, d] = parts(current);
  if (frequency === "weekly" || frequency === "biweekly") {
    const next = new Date(Date.UTC(y, m, d + (frequency === "weekly" ? 7 : 14)));
    return next.toISOString().slice(0, 10);
  }
  if (frequency === "semimonthly") {
    const [first, second] = semimonthlyDays(anchorDay);
    const firstHere = onDay(y, m, first);
    if (current < firstHere) return firstHere;
    const secondHere = onDay(y, m, second);
    if (current < secondHere) return secondHere;
    return onDay(y, m + 1, first);
  }
  return onDay(y, m + (MONTHS[frequency] ?? 1), anchorDay);
}

// Every date of the schedule from `start` (on it) up to and including
// `until`, at most `limit`.
export function occurrencesUntil(start: string, frequency: Frequency, anchorDay: number, until: string, limit = 400): string[] {
  const dates: string[] = [];
  for (let date = start; date <= until && dates.length < limit; date = nextOccurrence(date, frequency, anchorDay)) {
    dates.push(date);
  }
  return dates;
}

// The schedule's dates that fall in [from, to], working forward from a
// date known to be on it.
export function occurrencesBetween(anchorDate: string, frequency: Frequency, from: string, to: string): string[] {
  const anchorDay = parts(anchorDate)[2];
  let date = anchorDate;
  // Walk forward from the anchor; an anchor after `from` only counts from itself.
  for (let i = 0; i < 2000 && date < from; i++) date = nextOccurrence(date, frequency, anchorDay);
  return occurrencesUntil(date, frequency, anchorDay, to);
}
