import { voidDocument } from "@/lib/api/documents";

// POST /api/v1/invoices/:id/void
export const POST = voidDocument("invoice");
