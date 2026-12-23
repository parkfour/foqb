import { describe, expect, it } from "vitest";
import { billsDue, type ExpectedBill } from "@/lib/bills/expected";

const rent: ExpectedBill = {
  id: "b1", name: "Rent", match_text: "Oak Apts", min_amount: 1800, max_amount: 1800,
  frequency: "monthly", anchor_date: "2026-01-01", account_id: "chk",
};
const power: ExpectedBill = {
  id: "b2", name: "Power", match_text: "city power", min_amount: 60, max_amount: 140,
  frequency: "monthly", anchor_date: "2026-01-20", account_id: null,
};

describe("billsDue", () => {
  it("marks a bill paid by a matching payment near its date, others due or late", () => {
    const payments = [
      { id: "p1", date: "2026-02-28", name: "OAK APTS ONLINE PMT", amount: -1800, account_id: "chk" },
      { id: "p2", date: "2026-03-05", name: "City Power", amount: -55, account_id: "chk" }, // below the range
    ];
    const due = billsDue([rent, power], payments, "2026-03-01", "2026-03-31", "2026-03-10");
    expect(due.map((d) => [d.bill.name, d.due, d.status, d.amount])).toEqual([
      ["Rent", "2026-03-01", "paid", 1800],
      ["Power", "2026-03-20", "due", 100],
    ]);

    const late = billsDue([rent], [], "2026-03-01", "2026-03-31", "2026-03-10");
    expect(late[0].status).toBe("late");
  });

  it("uses one payment for one bill, and only from the bill's account", () => {
    const twice = { ...rent, id: "b3", frequency: "semimonthly" as const, min_amount: 900, max_amount: 900 };
    const payments = [
      { id: "p1", date: "2026-03-01", name: "Oak Apts", amount: -900, account_id: "chk" },
      { id: "p2", date: "2026-03-16", name: "Oak Apts", amount: -900, account_id: "sav" },
    ];
    const due = billsDue([twice], payments, "2026-03-01", "2026-03-31", "2026-03-31");
    expect(due.map((d) => [d.due, d.status, d.paid?.id ?? null])).toEqual([
      ["2026-03-01", "paid", "p1"],
      ["2026-03-16", "late", null],
    ]);
  });
});

describe("billsDue matching a promoted charge", () => {
  it("matches the merchant key Recurring Charges found", () => {
    const bill: ExpectedBill = { ...power, match_text: "city power" };
    const due = billsDue([bill], [{ id: "p", date: "2026-03-19", name: "CITY OF POWER #88", amount: -90, account_id: "x" }], "2026-03-01", "2026-03-31", "2026-03-25");
    expect(due[0].status).toBe("paid");
  });
});
