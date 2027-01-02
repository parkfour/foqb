import { CLASSES, recordCollection } from "@/lib/api/records";

// /api/v1/classes: list and add (lib/api/records.ts).
export const { GET, POST } = recordCollection(CLASSES);
