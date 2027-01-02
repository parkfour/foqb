import { voidDocument } from "@/lib/api/documents";

// POST /api/v1/bills/:id/void
export const POST = voidDocument("bill");
