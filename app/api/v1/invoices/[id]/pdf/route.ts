import { NextResponse, type NextRequest } from "next/server";
import { ApiError, authenticate } from "@/lib/api/auth";
import { badRequest, failure, isUuid } from "@/lib/api/v1";
import { loadInvoiceView } from "@/lib/ar/invoice-view";
import { invoicePdf, UndrawableTextError } from "@/lib/pdf/invoice-pdf";

// GET /api/v1/invoices/:id/pdf: the invoice as a PDF file.
export async function GET(req: NextRequest, route: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const caller = await authenticate(req.headers.get("authorization"), req.method);
    const { id } = await route.params;
    if (!isUuid(id)) throw badRequest("Not an invoice id");
    const invoice = await loadInvoiceView(caller.supabase, id);
    if (!invoice) throw new ApiError(404, "not_found", "Not found");
    let pdf: Buffer;
    try {
      pdf = await invoicePdf(invoice);
    } catch (e) {
      throw e instanceof UndrawableTextError ? new ApiError(422, "unsupported_text", e.message) : e;
    }
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(`Invoice-${invoice.invoiceNumber}.pdf`)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return failure(e);
  }
}
