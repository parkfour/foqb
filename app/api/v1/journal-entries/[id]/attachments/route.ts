import { NextResponse, type NextRequest } from "next/server";
import { ApiError, authenticate } from "@/lib/api/auth";
import { apiRoute, badRequest, failure, fromDatabase, isUuid } from "@/lib/api/v1";
import { MAX_ATTACHMENT_BYTES, cleanFileName, detectAttachmentType, toByteaHex } from "@/lib/attachments";

const ATTACHMENT_COLUMNS = "id, file_name, content_type, size_bytes, created_at";

// GET /api/v1/journal-entries/:id/attachments: list attachment metadata on an entry.
export const GET = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not an entry id");

  const { data: entry, error: entryError } = await caller.supabase
    .from("journal_entries")
    .select("id")
    .eq("id", params.id)
    .maybeSingle();
  if (entryError) throw fromDatabase(entryError);
  if (!entry) throw new ApiError(404, "not_found", "Journal entry not found");

  const { data, error } = await caller.supabase
    .from("attachments")
    .select(ATTACHMENT_COLUMNS)
    .eq("journal_entry_id", params.id)
    .order("created_at", { ascending: true });
  if (error) throw fromDatabase(error);
  return { data: data ?? [] };
});

// POST /api/v1/journal-entries/:id/attachments: attach a PDF or photo (multipart/form-data, field "file").
// Not through apiRoute, which reads the body as text; so no Idempotency-Key.
export async function POST(
  req: NextRequest,
  route: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const caller = await authenticate(req.headers.get("authorization"), req.method);
    const { id } = await route.params;
    if (!isUuid(id)) throw badRequest("Not an entry id");

    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      throw badRequest("Send multipart/form-data with a file field");
    }
    if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES) {
      throw badRequest("A file can be up to 4 MB");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = detectAttachmentType(bytes);
    if (!contentType) {
      throw badRequest("Attach a PDF or a photo (JPEG, PNG, WebP, HEIC or GIF)");
    }

    const { data: entry, error: entryError } = await caller.supabase
      .from("journal_entries")
      .select("id, organization_id, status")
      .eq("id", id)
      .maybeSingle();
    if (entryError) throw fromDatabase(entryError);
    if (!entry) throw new ApiError(404, "not_found", "Journal entry not found");
    // Likely an entry id from before its transaction was re-categorized.
    if (entry.status === "void") throw new ApiError(409, "voided", "This entry was voided; attach the file to the one that replaced it");

    const { data, error } = await caller.supabase
      .from("attachments")
      .insert({
        organization_id: entry.organization_id,
        journal_entry_id: entry.id,
        file_name: cleanFileName(file.name),
        content_type: contentType,
        size_bytes: bytes.length,
        data: toByteaHex(bytes),
      })
      .select(ATTACHMENT_COLUMNS)
      .single();
    if (error) throw fromDatabase(error);

    return NextResponse.json({ data }, { status: 201 });
  } catch (e) {
    return failure(e);
  }
}
