import { payDocument } from "@/lib/api/documents";

// POST /api/v1/invoices/:id/payments
export const POST = payDocument("invoice");
