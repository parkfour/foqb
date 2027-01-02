import { readFile } from "node:fs/promises";
import path from "node:path";
import { jsPDF } from "jspdf";
import type { InvoiceView } from "@/lib/ar/invoice-view";
import { toDocumentCurrency } from "@/lib/fx/document-currency";
import { formatMoney } from "@/lib/money";

// An invoice's PDF made on the server, laid out like its page (the page
// makes its own in the browser, from what's on screen).

// Shipped with the server: outputFileTracingIncludes in next.config.ts.
const FONTS = path.join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts");
const FONT = "LiberationSans";
const MARGIN = 48;
const LINE_HEIGHT = 1.35;
const LOGO_SHARE = 0.25;
const LOGO_MAX_HEIGHT = 90;
const PX_TO_PT = 0.75;
const MAX_LOGO_PIXELS = 16_000_000;
const MAX_TEXT = 20_000;
const COLUMN_GAP = 14;
const INK = "#0f172a";
const GRAY = "#64748b";
const RULE = "#cbd5e1";

// Text the font has no letters for (Korean, Chinese, Arabic…), which would
// leave blanks on an invoice, or far too long for one.
export class UndrawableTextError extends Error {}

let fonts: Promise<[string, string]> | undefined;
function loadFonts(): Promise<[string, string]> {
  fonts ??= Promise.all([readFile(path.join(FONTS, `${FONT}-Regular.ttf`), "base64"), readFile(path.join(FONTS, `${FONT}-Bold.ttf`), "base64")]);
  // A failed read is tried again next time.
  fonts.catch(() => (fonts = undefined));
  return fonts;
}

// The logo's bytes, if it's a kind a PDF holds (not SVG or WebP) and not
// one that unpacks into something enormous.
function logoImage(dataUrl: string | null): { bytes: Buffer; format: "PNG" | "JPEG" } | null {
  const match = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(dataUrl ?? "");
  if (!match) return null;
  const bytes = Buffer.from(match[2], "base64");
  if (match[1] !== "png") return { bytes, format: "JPEG" };
  if (bytes.length < 24 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > MAX_LOGO_PIXELS) return null;
  return { bytes, format: "PNG" };
}

interface TextStyle {
  size?: number;
  bold?: boolean;
  color?: string;
  right?: boolean;
  width?: number;
}

export async function invoicePdf(invoice: InvoiceView): Promise<Buffer> {
  const [regular, bold] = await loadFonts();
  const doc = new jsPDF({ unit: "pt", format: ["USD", "CAD", "MXN"].includes(invoice.currency) ? "letter" : "a4", compress: true });
  doc.addFileToVFS("regular.ttf", regular);
  doc.addFont("regular.ttf", FONT, "normal");
  doc.addFileToVFS("bold.ttf", bold);
  doc.addFont("bold.ttf", FONT, "bold");
  doc.setFont(FONT, "normal");
  doc.setProperties({ title: `Invoice ${invoice.invoiceNumber}` });
  const letters = (doc.getFont() as unknown as { metadata: { characterToGlyph: (code: number) => number } }).metadata;
  const pageWidth = doc.internal.pageSize.getWidth();
  const right = pageWidth - MARGIN;
  const bottom = doc.internal.pageSize.getHeight() - MARGIN;
  let y = MARGIN;

  const canDraw = (text: string) =>
    [...text].every((c) => {
      const code = c.codePointAt(0)!;
      // Right-to-left scripts have letters in the font, but need shaping.
      return c === "\n" || (!(code >= 0x590 && code < 0x900) && letters.characterToGlyph(code) !== 0);
    });

  // The text as it will be drawn: cut into lines that fit the width.
  function wrap(value: string, size: number, width: number): string[] {
    if (value.length > MAX_TEXT) throw new UndrawableTextError(`“${value.slice(0, 60)}…” is too long for the PDF (over ${MAX_TEXT} characters)`);
    const text = value.normalize("NFC").replace(/\r\n?/g, "\n").replace(/\t/g, " ");
    if (!canDraw(text)) throw new UndrawableTextError(`“${value.slice(0, 60)}” has characters this PDF's font can't draw; make the PDF in the app instead`);
    doc.setFont(FONT, "normal").setFontSize(size);
    return text.split("\n").flatMap((paragraph) => doc.splitTextToSize(paragraph, width) as string[]);
  }
  // Draws text from y down, wrapped to width; gives the height it took.
  function draw(value: string, x: number, top: number, { size = 10, bold: isBold, color = INK, right: isRight, width = right - MARGIN }: TextStyle = {}): number {
    // Bold letters are wider: a little less fits.
    const lines = wrap(value, size, isBold ? width * 0.9 : width);
    doc.setFont(FONT, isBold ? "bold" : "normal").setTextColor(color);
    lines.forEach((line, i) => doc.text(line, x, top + size + i * size * LINE_HEIGHT, { align: isRight ? "right" : "left" }));
    return lines.length * size * LINE_HEIGHT;
  }
  const rule = (at: number, from = MARGIN) => {
    doc.setDrawColor(RULE).setLineWidth(0.5).line(from, at, right, at);
  };
  // A currency sign the font lacks is written as its code.
  const money = (amount: number, currency = invoice.currency) => {
    const text = formatMoney(amount, currency);
    return canDraw(text) ? text : new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code", signDisplay: "negative" }).format(amount);
  };

  // On a new page when there's no room for this much more.
  const room = (height: number): boolean => {
    if (y + height <= bottom) return false;
    doc.addPage();
    y = MARGIN;
    return true;
  };
  // Draws text at y, going on to the next page as needed, and moves y on.
  const flow = (value: string, style: TextStyle & { size: number; width: number }) => {
    for (const line of wrap(value, style.size, style.width)) {
      room(style.size * LINE_HEIGHT);
      y += draw(line || " ", MARGIN, y, style);
    }
  };
  const widest = (texts: string[], size: number) => {
    doc.setFont(FONT, "bold").setFontSize(size);
    return Math.max(...texts.map((text) => doc.getTextWidth(text)));
  };

  // Who it's from, and the number.
  let nameAt = MARGIN;
  let logoHeight = 0;
  const logo = logoImage(invoice.organizationLogoDataUrl);
  if (logo) {
    try {
      const size = doc.getImageProperties(logo.bytes);
      const scale = Math.min(PX_TO_PT, ((right - MARGIN) * LOGO_SHARE) / size.width, LOGO_MAX_HEIGHT / size.height);
      doc.addImage(logo.bytes, logo.format, MARGIN, y, size.width * scale, size.height * scale);
      nameAt += size.width * scale + 10;
      logoHeight = size.height * scale;
    } catch (err) {
      console.error("Left a logo out of an invoice PDF", err);
    }
  }
  const nameHeight = draw(invoice.organizationName, nameAt, y, { size: 14, bold: true, width: right - 170 - nameAt });
  const numberHeight = draw("Invoice", right, y, { size: 20, bold: true, right: true }) + draw(invoice.invoiceNumber, right, y + 27, { color: GRAY, right: true, width: 160 });
  y += Math.max(logoHeight, nameHeight, numberHeight) + 24;

  // Who it's to, and the dates.
  let side = y;
  const status = invoice.status[0].toUpperCase() + invoice.status.slice(1);
  for (const line of [`Date: ${invoice.invoiceDate}`, invoice.dueDate && `Due: ${invoice.dueDate}`, `Status: ${status}`]) {
    if (line) side += draw(line, right, side, { right: true });
  }
  const half = (right - MARGIN) * 0.6;
  flow("Bill To", { size: 10, color: GRAY, width: half });
  flow(invoice.customer?.name ?? "—", { size: 10, width: half });
  for (const line of [invoice.customer?.email, invoice.customer?.billing_address]) {
    if (line) flow(line, { size: 10, color: GRAY, width: half });
  }
  y = (doc.getNumberOfPages() === 1 ? Math.max(y, side) : y) + 20;

  // What for.
  const figures = invoice.lines.map((l) => ({
    quantity: String(Number(l.quantity)),
    price: money(Number(l.unit_price)),
    amount: money(Number(l.amount)),
  }));
  const price = right - widest(["Unit Price", ...figures.map((f) => f.amount)], 10) - COLUMN_GAP;
  const quantity = price - widest(["Unit Price", ...figures.map((f) => f.price)], 10) - COLUMN_GAP;
  const columns = { quantity, price, amount: right };
  const descriptionWidth = quantity - widest(["Qty", ...figures.map((f) => f.quantity)], 10) - COLUMN_GAP - MARGIN;
  const heading = () => {
    draw("Description", MARGIN, y, { size: 8, color: GRAY });
    draw("Qty", columns.quantity, y, { size: 8, color: GRAY, right: true });
    draw("Unit Price", columns.price, y, { size: 8, color: GRAY, right: true });
    draw("Amount", columns.amount, y, { size: 8, color: GRAY, right: true });
    y += 15;
    rule(y);
    y += 5;
  };
  heading();
  for (const [i, line] of invoice.lines.entries()) {
    const description = wrap(line.description || "—", 10, descriptionWidth);
    // Kept together on a page if it fits on one.
    if (room(Math.min(description.length * 10 * LINE_HEIGHT + 10, bottom - MARGIN - 20))) heading();
    draw(figures[i].quantity, columns.quantity, y, { color: GRAY, right: true });
    draw(figures[i].price, columns.price, y, { color: GRAY, right: true });
    draw(figures[i].amount, columns.amount, y, { right: true });
    for (const part of description) {
      if (room(10 * LINE_HEIGHT)) heading();
      y += draw(part || " ", MARGIN, y);
    }
    y += 4;
    rule(y);
    y += 5;
  }

  // What it comes to.
  const { taxes, taxAmount } = invoice;
  const totals: [string, number, boolean?][] = [
    ["Subtotal", invoice.subtotal],
    ...(taxes.length > 0 ? taxes.map((t): [string, number] => [`${t.name} (${t.rate}%)`, t.amount]) : taxAmount > 0 ? [[`Tax (${invoice.taxRate}%)`, taxAmount] as [string, number]] : []),
    ["Total", invoice.total],
    ...(invoice.status === "void" ? [] : [["Balance Due", invoice.remaining, true] as [string, number, boolean]]),
  ];
  const totalsAt = right - 220;
  const labelWidth = Math.max(220 - COLUMN_GAP - widest(totals.map(([, amount]) => money(amount)), 10), 80);
  y += 6;
  room(totals.length * 16 + 20);
  for (const [label, amount, isLast] of totals) {
    if (isLast) rule(y, totalsAt);
    if (isLast) y += 4;
    const height = draw(label, totalsAt, y, { color: GRAY, width: labelWidth });
    draw(money(amount), right, y, { bold: isLast, right: true });
    y += height + 2;
  }
  const { foreign } = invoice;
  if (foreign) {
    const inForeign = (amount: number) => money(toDocumentCurrency(amount, foreign.rate), foreign.currency);
    const due = invoice.status === "void" ? "" : `, ${inForeign(invoice.remaining)} due`;
    y += draw(`In ${foreign.currency}: ${inForeign(invoice.total)}${due} (at ${foreign.rate})`, right, y, { size: 8, color: GRAY, right: true });
  }

  if (invoice.notes.length > 0) {
    y += 20;
    const height = invoice.notes.reduce((sum, note) => sum + wrap(note, 8, right - MARGIN).length * 8 * LINE_HEIGHT, 12);
    room(Math.min(height, bottom - MARGIN));
    rule(y);
    y += 8;
    for (const note of invoice.notes) flow(note, { size: 8, color: GRAY, width: right - MARGIN });
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; pages > 1 && page <= pages; page++) {
    doc.setPage(page);
    draw(`${invoice.invoiceNumber}, page ${page} of ${pages}`, right, bottom + 10, { size: 8, color: GRAY, right: true });
  }
  return Buffer.from(doc.output("arraybuffer"));
}
