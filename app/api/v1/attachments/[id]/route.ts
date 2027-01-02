import { NextResponse, type NextRequest } from "next/server";
import { ApiError, authenticate } from "@/lib/api/auth";
import { apiRoute, badRequest, failure, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";
import { fromByteaHex } from "@/lib/attachments";

// GET /api/v1/attachments/:id: download the raw file (?download for attachment disposition).
export async function GET(
  req: NextRequest,
  route: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const caller = await authenticate(req.headers.get("authorization"), req.method);
    const { id } = await route.params;
    if (!isUuid(id)) throw badRequest("Not an attachment id");

    const { data, error } = await caller.supabase
      .from("attachments")
      .select("file_name, content_type, data")
      .eq("id", id)
      .maybeSingle();
    if (error) throw fromDatabase(error);
    if (!data) throw new ApiError(404, "not_found", "Attachment not found");

    const disposition = req.nextUrl.searchParams.has("download") ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(fromByteaHex(data.data as string)), {
      headers: {
        "Content-Type": data.content_type as string,
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(data.file_name as string)}`,
        "X-Content-Type-Options": "nosniff",
        ...(data.content_type === "application/pdf"
          ? {}
          : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return failure(e);
  }
}

// DELETE /api/v1/attachments/:id: remove an attachment (owners and accountants).
export const DELETE = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not an attachment id");
  const { data, error } = await caller.supabase.from("attachments").delete().eq("id", params.id).select("id");
  if (error) throw fromDatabase(error);
  if (!data?.length) {
    // Nothing deleted: not there, or there but not theirs to delete.
    const { data: seen } = await caller.supabase.from("attachments").select("id").eq("id", params.id).maybeSingle();
    throw seen ? forbidden() : new ApiError(404, "not_found", "Attachment not found");
  }
  return { data: { id: params.id, deleted: true } };
});
