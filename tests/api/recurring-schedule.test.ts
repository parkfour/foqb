import { describe, expect, it } from "vitest";
import { nextOccurrence, occurrencesBetween, occurrencesUntil } from "@/lib/recurring/schedule";

describe("recurring schedule", () => {
  it("keeps a month-end anchor through short months", () => {
    expect(occurrencesUntil("2026-01-31", "monthly", 31, "2026-05-31")).toEqual([
      "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31",
    ]);
    expect(nextOccurrence("2024-01-31", "monthly", 31)).toBe("2024-02-29");
  });

  it("steps weeks, quarters and years", () => {
    expect(nextOccurrence("2026-12-28", "weekly", 28)).toBe("2027-01-04");
    expect(nextOccurrence("2026-12-28", "biweekly", 28)).toBe("2027-01-11");
    expect(nextOccurrence("2026-11-30", "quarterly", 30)).toBe("2027-02-28");
    expect(nextOccurrence("2027-02-28", "quarterly", 30)).toBe("2027-05-30");
    expect(nextOccurrence("2024-02-29", "yearly", 29)).toBe("2025-02-28");
  });

  it("runs twice a month", () => {
    expect(occurrencesUntil("2026-01-15", "semimonthly", 15, "2026-03-01")).toEqual([
      "2026-01-15", "2026-01-30", "2026-02-15", "2026-02-28",
    ]);
    expect(occurrencesUntil("2026-01-01", "semimonthly", 1, "2026-02-01")).toEqual(["2026-01-01", "2026-01-16", "2026-02-01"]);
    expect(occurrencesUntil("2026-01-31", "semimonthly", 31, "2026-02-28")).toEqual(["2026-01-31", "2026-02-16", "2026-02-28"]);
  });

  it("finds a schedule's dates in a month", () => {
    expect(occurrencesBetween("2025-06-03", "monthly", "2026-03-01", "2026-03-31")).toEqual(["2026-03-03"]);
    expect(occurrencesBetween("2026-03-20", "monthly", "2026-03-01", "2026-03-31")).toEqual(["2026-03-20"]);
    expect(occurrencesBetween("2026-04-20", "monthly", "2026-03-01", "2026-03-31")).toEqual([]);
    expect(occurrencesBetween("2026-02-27", "weekly", "2026-03-01", "2026-03-31")).toEqual([
      "2026-03-06", "2026-03-13", "2026-03-20", "2026-03-27",
    ]);
  });
});
