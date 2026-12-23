import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExchangeRate, ServerPluginParts } from "@/lib/plugins/types";
import { serverPluginParts } from "@/plugins/server";

// The exchange rate on a day: from exchange_rates if it's been looked up
// before, else from the first enabled plugin with history (the Exchange
// Rates plugin's ECB rates), kept in exchange_rates for next time. Null
// when no source has it: the caller asks the person for the rate.
export async function rateOn(
  reader: SupabaseClient,
  writer: SupabaseClient | null,
  from: string,
  to: string,
  date: string,
  enabledIds: string[],
  parts: Record<string, ServerPluginParts> = serverPluginParts,
): Promise<ExchangeRate | null> {
  if (from === to) return { rate: 1, asOf: date, source: "same currency" };
  const { data } = await reader
    .from("exchange_rates")
    .select("rate, rate_date, source")
    .eq("base_currency", from)
    .eq("quote_currency", to)
    .eq("rate_date", date)
    .maybeSingle();
  if (data) return { rate: Number(data.rate), asOf: data.rate_date, source: data.source };

  for (const id of enabledIds) {
    const source = parts[id]?.exchangeRates?.rateOn;
    if (!source) continue;
    let quote: ExchangeRate | null = null;
    try {
      quote = await source(from, to, date);
    } catch {
      // A source that fails is skipped, like one with no quote.
    }
    if (!quote || !Number.isFinite(quote.rate) || quote.rate <= 0) continue;
    // Kept under the day asked for: a Saturday keeps Friday's rate.
    const { error } = writer
      ? await writer.from("exchange_rates").upsert(
          { base_currency: from, quote_currency: to, rate_date: date, rate: quote.rate, source: quote.source.slice(0, 100) },
          { onConflict: "base_currency,quote_currency,rate_date", ignoreDuplicates: true },
        )
      : { error: null };
    if (error) console.error(`Couldn't keep the ${from}/${to} rate for ${date}: ${error.message}`);
    return quote;
  }
  return null;
}
