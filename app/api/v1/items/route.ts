import { ITEMS, recordCollection } from "@/lib/api/records";

// /api/v1/items: list and add (lib/api/records.ts).
export const { GET, POST } = recordCollection(ITEMS);
