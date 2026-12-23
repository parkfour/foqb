import { describe, expect, it } from "vitest";
import { describeForeignLine } from "@/lib/fx/describe";
import { parseDocumentCurrency, toDocumentCurrency } from "@/lib/fx/document-currency";

describe("describeForeignLine", () => {
  it("shows the foreign amount, rate and book amount", () => {
    expect(describeForeignLine({ foreign_currency: "EUR", foreign_amount: "42", exchange_rate: "1.08" }, null, 45.36, "USD")).toBe(
      "€42.00 @ 1.08 → $45.36",
    );
    expect(describeForeignLine({ foreign_amount: 100, exchange_rate: null }, "KRW", 0.07, "USD")).toBe("₩100 → $0.07");
    expect(describeForeignLine({ foreign_amount: 0 }, "EUR", 5, "USD")).toBeNull();
    expect(describeForeignLine({}, null, 5, "USD")).toBeNull();
  });
});

describe("parseDocumentCurrency", () => {
  it("leaves the book's currency alone and needs a rate for another", () => {
    expect(parseDocumentCurrency({ currency: "" }, "USD")).toEqual({ currency: null, exchange_rate: null });
    expect(parseDocumentCurrency({ currency: "usd" }, "USD")).toEqual({ currency: null, exchange_rate: null });
    expect(parseDocumentCurrency({ currency: "eur", exchange_rate: "1.1" }, "USD")).toEqual({ currency: "EUR", exchange_rate: 1.1 });
    expect(parseDocumentCurrency({ currency: "EUR" }, "USD")).toEqual({ error: "Give the exchange rate: USD per EUR" });
    expect(parseDocumentCurrency({ currency: "EURO", exchange_rate: 1 }, "USD")).toHaveProperty("error");
    expect(toDocumentCurrency(1100, 1.1)).toBe(1000);
  });
});
