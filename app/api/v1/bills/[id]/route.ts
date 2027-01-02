import { readDocument } from "@/lib/api/documents";

// GET /api/v1/bills/:id
export const GET = readDocument("bill");
