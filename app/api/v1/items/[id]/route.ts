import { ITEMS, recordItem } from "@/lib/api/records";

// /api/v1/items/:id: read and change (lib/api/records.ts).
export const { GET, PATCH } = recordItem(ITEMS);
