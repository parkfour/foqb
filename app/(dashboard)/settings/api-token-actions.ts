"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { newToken, TOKEN_SCOPES, type TokenScope } from "@/lib/api/tokens";

const MAX_DAYS = 366;

// Makes a personal access token for the signed-in user. The token is
// returned this once; only its hash is kept. Row-level security makes it
// theirs, and asks for their second factor if they have one.
export async function createApiToken(
  _prev: { error: string | null; token?: string },
  formData: FormData,
): Promise<{ error: string | null; token?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sign in again" };
  const name = String(formData.get("name") ?? "").trim();
  if (!name || name.length > 100) return { error: "Name the token (up to 100 characters)" };
  const scopes = formData.getAll("scopes").map(String).filter((s): s is TokenScope => (TOKEN_SCOPES as readonly string[]).includes(s));
  if (scopes.length === 0) return { error: "Choose what it can do" };
  const days = Number(formData.get("expires_in_days") ?? 90);
  if (!Number.isInteger(days) || days < 0 || days > MAX_DAYS) return { error: `Expiry is 0 (never) to ${MAX_DAYS} days` };

  const { token, hash, prefix } = newToken();
  const { error } = await supabase.from("user_api_tokens").insert({
    user_id: user.id,
    name,
    token_hash: hash,
    token_prefix: prefix,
    scopes: [...new Set(scopes)],
    expires_at: days === 0 ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
  });
  if (error) return { error: error.message };
  revalidatePath("/settings");
  return { error: null, token };
}

export async function revokeApiToken(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("user_api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id).is("revoked_at", null);
  if (error) throw new Error(error.message);
  revalidatePath("/settings");
}
