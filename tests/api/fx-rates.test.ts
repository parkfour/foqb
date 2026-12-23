import { describe, expect, it, vi } from "vitest";
import { createSupabaseMock, ok } from "./supabase-mock";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rateOn } from "@/lib/fx/rates";

const asClient = (c: unknown) => c as SupabaseClient;
import { fetchRateOn } from "@/plugins/exchange-rates/server";

describe("rateOn", () => {
  it("uses a kept rate without asking a plugin", async () => {
    const { client } = createSupabaseMock({ tables: { exchange_rates: { select: ok({ rate: "1.08", rate_date: "2026-03-02", source: "ECB" }) } } });
    const source = vi.fn();
    const quote = await rateOn(asClient(client), null, "EUR", "USD", "2026-03-02", ["fx"], { fx: { exchangeRates: { rate: vi.fn(), rateOn: source } } });
    expect(quote).toEqual({ rate: 1.08, asOf: "2026-03-02", source: "ECB" });
    expect(source).not.toHaveBeenCalled();
  });

  it("asks the plugin and keeps its answer under the day asked for", async () => {
    const reader = createSupabaseMock({ tables: { exchange_rates: { select: ok(null) } } });
    const writer = createSupabaseMock({ tables: { exchange_rates: { upsert: ok(null) } } });
    const source = vi.fn(async () => ({ rate: 1.09, asOf: "2026-02-27", source: "ECB" }));
    const quote = await rateOn(asClient(reader.client), asClient(writer.client), "EUR", "USD", "2026-03-01", ["off", "fx"], {
      fx: { exchangeRates: { rate: vi.fn(), rateOn: source } },
    });
    expect(quote?.rate).toBe(1.09);
    expect(writer.tables.exchange_rates.upsert).toHaveBeenCalledWith(
      { base_currency: "EUR", quote_currency: "USD", rate_date: "2026-03-01", rate: 1.09, source: "ECB" },
      expect.anything(),
    );
  });
});

describe("fetchRateOn", () => {
  it("asks Frankfurter for the day and reads its answer", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ date: "2026-02-27", rates: { USD: 1.0842 } })));
    expect(await fetchRateOn("EUR", "USD", "2026-03-01", fetcher as unknown as typeof fetch)).toEqual({
      rate: 1.0842, asOf: "2026-02-27", source: "European Central Bank reference rate",
    });
    expect(String((fetcher.mock.calls[0] as unknown[])[0])).toBe("https://api.frankfurter.dev/v1/2026-03-01?base=EUR&symbols=USD");
    expect(await fetchRateOn("eur", "USD", "2026-03-01", fetcher as unknown as typeof fetch)).toBeNull();
  });
});
