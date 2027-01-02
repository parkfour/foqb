// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { InvoiceView } from "@/lib/ar/invoice-view";
import { invoicePdf, UndrawableTextError } from "@/lib/pdf/invoice-pdf";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const invoice = (changes: Partial<InvoiceView> = {}): InvoiceView => ({
  organizationId: "o",
  organizationName: "Café Łódź",
  organizationLogoDataUrl: null,
  currency: "USD",
  invoiceNumber: "INV-7",
  invoiceDate: "2026-03-01",
  dueDate: "2026-03-31",
  status: "partial",
  customer: { name: "Иван & Sons", email: "ivan@example.com", billing_address: "1 Main St\r\nSpringfield" },
  lines: [{ description: "Design work", quantity: 2, unit_price: 50, amount: 100 }],
  subtotal: 100,
  taxRate: 0,
  taxAmount: 10,
  taxes: [{ name: "City", rate: 10, amount: 10 }],
  total: 110,
  remaining: 60,
  notes: ["VAT no. 123"],
  foreign: null,
  ...changes,
});

// Every piece of text with where its baseline is, page by page.
async function read(pdf: Buffer): Promise<{ pages: number; text: string; lowest: number }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(pdf) }).promise;
  let text = "";
  let lowest = Infinity;
  for (let n = 1; n <= doc.numPages; n++) {
    for (const item of (await (await doc.getPage(n)).getTextContent()).items) {
      if (!("str" in item)) continue;
      text += `${item.str}\n`;
      if (item.str) lowest = Math.min(lowest, item.transform[5]);
    }
  }
  return { pages: doc.numPages, text, lowest };
}

describe("invoicePdf", () => {
  it("prints everything on the invoice", async () => {
    const { pages, text } = await read(await invoicePdf(invoice({ organizationLogoDataUrl: PNG, foreign: { currency: "EUR", rate: 1.1 } })));
    expect(pages).toBe(1);
    for (const part of ["Café Łódź", "INV-7", "Иван & Sons", "Springfield", "Design work", "$50.00", "City (10%)", "$110.00", "Balance Due", "$60.00", "VAT no. 123", "€100.00"]) {
      expect(text).toContain(part);
    }
  });

  it("goes on to more pages, and through a description longer than a page", async () => {
    const lines = Array.from({ length: 90 }, (_, i) => ({ description: `Line ${i}`, quantity: 1, unit_price: 1, amount: 1 }));
    const many = await read(await invoicePdf(invoice({ lines })));
    expect(many.pages).toBeGreaterThan(2);
    expect(many.text).toContain("Line 89\n");
    expect(many.text).toContain(`page 2 of ${many.pages}`);
    expect(many.lowest).toBeGreaterThan(20);

    const long = Array.from({ length: 120 }, (_, i) => `Step ${i}.`).join("\n");
    const spread = await read(await invoicePdf(invoice({ lines: [{ description: long, quantity: 1, unit_price: 1, amount: 1 }] })));
    expect(spread.pages).toBeGreaterThan(1);
    expect(spread.text).toContain("Step 119.");
    expect(spread.lowest).toBeGreaterThan(20);
  });

  it("keeps big amounts apart, and long addresses and notes on the page", async () => {
    const pdf = await invoicePdf(
      invoice({ currency: "IDR", subtotal: 1.5e9, total: 1.5e9, remaining: 1.5e9, lines: [{ description: "Rice", quantity: 1, unit_price: 1.5e9, amount: 1.5e9 }] }),
    );
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const page = await (await getDocument({ data: new Uint8Array(pdf) }).promise).getPage(1);
    const row = (await page.getTextContent()).items.flatMap((i) => ("str" in i && /1,500,000,000/.test(i.str) ? [{ y: i.transform[5], x: i.transform[4], end: i.transform[4] + i.width }] : []));
    const [price, amount] = row.filter((i) => i.y === row[0].y).sort((a, b) => a.x - b.x);
    expect(price.end).toBeLessThan(amount.x);

    const long = Array.from({ length: 150 }, (_, i) => `Row ${i}`).join("\n");
    const spread = await read(await invoicePdf(invoice({ customer: { name: "A", email: null, billing_address: long }, notes: [long] })));
    expect(spread.text.match(/Row 149\n/g)).toHaveLength(2);
    expect(spread.lowest).toBeGreaterThan(20);
    await expect(invoicePdf(invoice({ notes: ["\n".repeat(30_000)] }))).rejects.toThrow(/too long/);
  });

  it("refuses text its font can't draw, but writes a missing currency sign as the code", async () => {
    await expect(invoicePdf(invoice({ customer: { name: "주식회사", email: null, billing_address: null } }))).rejects.toThrow(UndrawableTextError);
    await expect(invoicePdf(invoice({ notes: ["שלום"] }))).rejects.toThrow(UndrawableTextError);
    expect((await read(await invoicePdf(invoice({ currency: "KRW" })))).text).toMatch(/₩60|KRW/);
  });

  it("leaves out a logo it can't use", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const huge = Buffer.from(PNG.split(",")[1], "base64");
    huge.writeUInt32BE(60000, 16);
    huge.writeUInt32BE(60000, 20);
    for (const logo of ["data:image/svg+xml;base64,PHN2Zy8+", "data:image/jpeg;base64,AAAA", `data:image/png;base64,${huge.toString("base64")}`]) {
      expect((await read(await invoicePdf(invoice({ organizationLogoDataUrl: logo })))).text).toContain("INV-7");
    }
  });
});
