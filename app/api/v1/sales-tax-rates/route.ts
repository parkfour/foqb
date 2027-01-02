import { recordCollection, SALES_TAX_RATES } from "@/lib/api/records";

// GET /api/v1/sales-tax-rates: for an invoice's tax_rate_ids. Set up in the app.
export const { GET } = recordCollection(SALES_TAX_RATES);
