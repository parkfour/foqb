import { createHash, randomBytes } from "node:crypto";

// Personal access tokens: "foqb_pat_" and 32 random bytes, base64url. Only
// the SHA-256 hash is stored.
export const TOKEN_PREFIX = "foqb_pat_";
export const TOKEN_SCOPES = ["read", "write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export function newToken(): { token: string; hash: string; prefix: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), prefix: token.slice(0, TOKEN_PREFIX.length + 4) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// GET, HEAD and OPTIONS read; everything else writes.
export function scopeFor(method: string): TokenScope {
  return ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "read" : "write";
}
