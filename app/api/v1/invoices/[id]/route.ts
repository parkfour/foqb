import { readDocument } from "@/lib/api/documents";

// GET /api/v1/invoices/:id
export const GET = readDocument("invoice");
