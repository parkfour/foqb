import { CUSTOMERS, recordCollection } from "@/lib/api/records";

// /api/v1/customers: list and add (lib/api/records.ts).
export const { GET, POST } = recordCollection(CUSTOMERS);
