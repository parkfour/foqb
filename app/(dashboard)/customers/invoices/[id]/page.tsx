import { notFound, redirect } from "next/navigation";
import { InvoiceDetail } from "@/components/customers/invoice-detail";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { loadInvoiceView } from "@/lib/ar/invoice-view";

export default async function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const orgId = await getCurrentOrgId();

  if (!orgId) {
    redirect("/");
  }

  const invoice = await loadInvoiceView(await createClient(), id, orgId);

  if (!invoice) {
    notFound();
  }

  return (
    <InvoiceDetail
      invoiceId={id}
      organizationName={invoice.organizationName}
      organizationLogoDataUrl={invoice.organizationLogoDataUrl}
      invoiceNumber={invoice.invoiceNumber}
      invoiceDate={invoice.invoiceDate}
      dueDate={invoice.dueDate}
      status={invoice.status}
      customer={invoice.customer}
      lines={invoice.lines}
      subtotal={invoice.subtotal}
      taxRate={invoice.taxRate}
      taxAmount={invoice.taxAmount}
      taxes={invoice.taxes}
      total={invoice.total}
      remaining={invoice.remaining}
      notes={invoice.notes}
      foreign={invoice.foreign}
    />
  );
}
