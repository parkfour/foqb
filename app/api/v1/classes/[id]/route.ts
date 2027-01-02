import { CLASSES, recordItem } from "@/lib/api/records";

// /api/v1/classes/:id: read and change (lib/api/records.ts).
export const { GET, PATCH } = recordItem(CLASSES);
