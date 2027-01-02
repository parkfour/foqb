import { VENDORS, recordItem } from "@/lib/api/records";

// /api/v1/vendors/:id: read and change (lib/api/records.ts).
export const { GET, PATCH } = recordItem(VENDORS);
