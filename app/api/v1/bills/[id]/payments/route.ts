import { payDocument } from "@/lib/api/documents";

// POST /api/v1/bills/:id/payments
export const POST = payDocument("bill");
