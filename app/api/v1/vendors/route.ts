import { VENDORS, recordCollection } from "@/lib/api/records";

// /api/v1/vendors: list and add (lib/api/records.ts).
export const { GET, POST } = recordCollection(VENDORS);
