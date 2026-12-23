import { createClient } from "@/lib/supabase/server";
import { NewApiTokenForm } from "@/components/settings/new-api-token-form";
import { revokeApiToken } from "@/app/(dashboard)/settings/api-token-actions";

interface TokenRow {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

// Your personal access tokens for the API (/api/v1): each acts as you, in
// every book you belong to, with what your role allows.
export async function ApiTokensSection() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("user_api_tokens")
    .select("id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at")
    .order("created_at", { ascending: false });
  const tokens = (data ?? []) as TokenRow[];
  const now = new Date().toISOString();
  return (
    <section id="api-tokens" aria-labelledby="api-tokens-heading" className="scroll-mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="api-tokens-heading" className="mb-1 text-sm font-semibold text-slate-900">
        API tokens
      </h2>
      <p className="mb-3 text-sm text-slate-600">
        For scripts and other apps: a token acts as you, in every book you belong to, and can do only what your role
        allows. See <a href="/api/v1/openapi.json" className="underline">the API description</a>.
      </p>
      <NewApiTokenForm />
      {tokens.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <caption className="sr-only">Your API tokens</caption>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 font-medium">Name</th>
              <th className="py-2 font-medium">Can</th>
              <th className="py-2 font-medium">Last used</th>
              <th className="py-2 font-medium">Expires</th>
              <th className="py-2"><span className="sr-only">Revoke</span></th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => {
              const dead = Boolean(t.revoked_at) || Boolean(t.expires_at && t.expires_at <= now);
              return (
                <tr key={t.id} className={`border-b border-slate-100 last:border-0 ${dead ? "text-slate-400" : ""}`}>
                  <td className="py-2">
                    {t.name}
                    <span className="block font-mono text-xs text-slate-500">{t.token_prefix}…</span>
                  </td>
                  <td className="py-2">{t.scopes.join(", ")}</td>
                  <td className="py-2">{t.last_used_at ? t.last_used_at.slice(0, 10) : "never"}</td>
                  <td className="py-2">{t.revoked_at ? "revoked" : t.expires_at ? t.expires_at.slice(0, 10) : "never"}</td>
                  <td className="py-2 text-right">
                    {!dead && (
                      <form action={revokeApiToken.bind(null, t.id)}>
                        <button type="submit" aria-label={`Revoke ${t.name}`} className="text-xs text-rose-700 underline hover:text-rose-900">
                          Revoke
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
