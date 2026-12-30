import { SignJWT } from "jose";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { TOKEN_PREFIX, hashToken, scopeFor, type TokenScope } from "@/lib/api/tokens";

// A request to /api/v1 with "Authorization: Bearer foqb_pat_…": the token
// is looked up by its hash (service role, since nobody is signed in yet),
// then the request runs as the token's user through a database client
// signed with a short token of their own, so row-level security applies.
// Never the service role for the request itself.

export const API_RATE_LIMIT = 120; // requests
export const API_RATE_WINDOW_SECONDS = 60;
const SESSION_SECONDS = 300;

export interface ApiCaller {
  supabase: SupabaseClient;
  userId: string;
  tokenId: string;
  scopes: TokenScope[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface TokenRow {
  id: string;
  user_id: string;
  scopes: TokenScope[];
  expires_at: string | null;
  revoked_at: string | null;
}

export async function authenticate(authorization: string | null, method: string, now = new Date()): Promise<ApiCaller> {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new ApiError(503, "api_not_configured", "This instance hasn't turned the API on (SUPABASE_JWT_SECRET)");

  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token || !token.startsWith(TOKEN_PREFIX)) {
    throw new ApiError(401, "unauthorized", "Send a personal access token: Authorization: Bearer foqb_pat_…");
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("user_api_tokens")
    .select("id, user_id, scopes, expires_at, revoked_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (error) throw new ApiError(500, "internal", "Couldn't check the token");
  const row = data as TokenRow | null;
  if (!row || row.revoked_at || (row.expires_at && new Date(row.expires_at) <= now)) {
    throw new ApiError(401, "unauthorized", "That token is unknown, revoked or expired");
  }
  const scope = scopeFor(method);
  if (!row.scopes.includes(scope)) throw new ApiError(403, "insufficient_scope", `This token can't ${scope}`);

  if (!(await checkRateLimit("api-token", row.id, API_RATE_LIMIT, API_RATE_WINDOW_SECONDS))) {
    throw new ApiError(429, "rate_limited", `Over ${API_RATE_LIMIT} requests a minute; slow down`);
  }

  // Not awaited for the answer: when it was last used is a convenience.
  void admin.from("user_api_tokens").update({ last_used_at: now.toISOString() }).eq("id", row.id).then(({ error: e }) => {
    if (e) console.error(`Couldn't note API token use: ${e.message}`);
  });

  return { supabase: await clientFor(row.user_id, secret, now), userId: row.user_id, tokenId: row.id, scopes: row.scopes };
}

// A database client acting as the user. The token counts as a second
// factor (it could only be made from a session that passed one, when the
// user has one, and turning one on in Settings revokes the tokens made
// before it), so it carries aal2. A factor enrolled straight through
// Supabase Auth's API doesn't revoke them.
export async function mintUserJwt(userId: string, secret: string, now = new Date()): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ role: "authenticated", aal: "aal2" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(userId)
    .setAudience("authenticated")
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_SECONDS)
    .sign(new TextEncoder().encode(secret));
}

async function clientFor(userId: string, secret: string, now: Date): Promise<SupabaseClient> {
  const jwt = await mintUserJwt(userId, secret, now);
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
