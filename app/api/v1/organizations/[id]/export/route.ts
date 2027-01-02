import type { NextRequest } from "next/server";
import { ApiError, authenticate } from "@/lib/api/auth";
import { roleInBook } from "@/lib/api/accounts";
import { badRequest, failure, isUuid } from "@/lib/api/v1";
import { buildOrganizationSnapshot, snapshotResponse } from "@/lib/org/export-snapshot";

// GET /api/v1/organizations/:id/export: the book's backup file, the same
// one Settings downloads. Owners only, as there.
export async function GET(req: NextRequest, route: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const caller = await authenticate(req.headers.get("authorization"), req.method);
    const { id } = await route.params;
    if (!isUuid(id)) throw badRequest("Not a book id");
    const role = await roleInBook(caller, id);
    if (!role) throw new ApiError(404, "not_found", "Not found");
    if (role !== "owner") throw new ApiError(403, "forbidden", "Only an owner can download a backup");
    return snapshotResponse(await buildOrganizationSnapshot(caller.supabase, id), id);
  } catch (e) {
    return failure(e);
  }
}
