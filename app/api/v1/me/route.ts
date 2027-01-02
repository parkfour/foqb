import { apiRoute, fromDatabase } from "@/lib/api/v1";
import { ApiError } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/admin";

// GET /api/v1/me: who the token belongs to, and the token itself. Email and
// two-factor are in Supabase Auth, out of the user's own database session's
// reach, so the service role reads them: this user's record and no other.
export const GET = apiRoute(async ({ caller }) => {
  const [{ data: auth, error: authError }, { data: token, error: tokenError }] = await Promise.all([
    createAdminClient().auth.admin.getUserById(caller.userId),
    caller.supabase.from("user_api_tokens").select("id, name, scopes, expires_at").eq("id", caller.tokenId).maybeSingle(),
  ]);
  if (authError || !auth.user) throw new ApiError(500, "internal", "Couldn't read your profile");
  if (tokenError) throw fromDatabase(tokenError);
  return {
    data: {
      id: auth.user.id,
      email: auth.user.email ?? null,
      created_at: auth.user.created_at,
      two_factor: (auth.user.factors ?? []).some((f) => f.status === "verified"),
      token,
    },
  };
});
