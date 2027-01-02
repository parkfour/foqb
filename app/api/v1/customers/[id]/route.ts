import { CUSTOMERS, recordItem } from "@/lib/api/records";

// /api/v1/customers/:id: read and change (lib/api/records.ts).
export const { GET, PATCH } = recordItem(CUSTOMERS);
