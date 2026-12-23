import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { PostgrestClient } from "@supabase/postgrest-js";
import { addMember, asUser, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks } from "./rest";
import { mintUserJwt } from "@/lib/api/auth";
import { hashToken, newToken } from "@/lib/api/tokens";

describe("the public API's tokens and sessions (20260101000105)", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
  });

  describe("user_api_tokens", () => {
    beforeEach(async () => {
      await client.query("BEGIN");
    });
    afterEach(async () => {
      await client.query("ROLLBACK");
    });

    async function refused(sql: string, params: unknown[], pattern: RegExp) {
      await client.query("SAVEPOINT s");
      await expect(client.query(sql, params)).rejects.toThrow(pattern);
      await client.query("ROLLBACK TO SAVEPOINT s");
    }

    it("lets a user make, see and revoke only their own tokens, and change nothing else", async () => {
      const ann = await createUser(client, `ann-${newId()}@example.com`);
      const bob = await createUser(client, `bob-${newId()}@example.com`);
      const { hash, prefix } = newToken();
      await asUser(client, ann);
      const id = (
        await client.query(
          "insert into user_api_tokens (user_id, name, token_hash, token_prefix, scopes) values ($1, 'Sheet', $2, $3, '{read}') returning id",
          [ann, hash, prefix],
        )
      ).rows[0].id;
      await refused(
        "insert into user_api_tokens (user_id, name, token_hash, token_prefix, scopes) values ($1, 'Theirs', $2, 'x', '{read}')",
        [bob, hashToken("other")],
        /row-level security/,
      );
      await refused("update user_api_tokens set scopes = '{read,write}' where id = $1", [id], /only be revoked/);
      await refused(
        "insert into user_api_tokens (user_id, name, token_hash, token_prefix, scopes) values ($1, 'Bad', $2, 'x', '{admin}')",
        [ann, hashToken("bad")],
        /check constraint/,
      );
      await client.query("update user_api_tokens set revoked_at = now() where id = $1", [id]);
      await client.query("RESET ROLE");

      await asUser(client, bob);
      expect((await client.query("select id from user_api_tokens")).rows).toEqual([]);
      await client.query("RESET ROLE");
      expect((await client.query("select revoked_at is not null as revoked from user_api_tokens where id = $1", [id])).rows[0].revoked).toBe(true);
    });

    it("keeps idempotency keys from signed-in users", async () => {
      const ann = await createUser(client, `ann-${newId()}@example.com`);
      await asUser(client, ann);
      await refused(
        "insert into api_idempotency_keys (user_id, key, method, path, request_hash) values ($1, 'k', 'POST', '/x', $2)",
        [ann, hashToken("x")],
        /row-level security/,
      );
      await client.query("RESET ROLE");
    });
  });

  it("acts as the token's user through PostgREST: their books only, their role's rights, MFA satisfied", async () => {
    const owner = await createUser(client, `api-owner-${newId()}@example.com`);
    const viewer = await createUser(client, `api-viewer-${newId()}@example.com`);
    const stranger = await createUser(client, `api-stranger-${newId()}@example.com`);
    const org = await createOrg(client, "API Book");
    const other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    // The owner has a second factor: a session without aal2 would see nothing.
    await client.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
    const cash = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1000" });
    await createAccount(client, other, { type: "asset", name: "Hidden", accountNumber: "1000" });

    const as = async (userId: string) =>
      new PostgrestClient(inject("restUrl"), {
        headers: { Authorization: `Bearer ${await mintUserJwt(userId, inject("jwtSecret"))}` },
      });
    try {
      const ownerApi = await as(owner);
      const { data: accounts } = await ownerApi.from("accounts").select("id, name");
      expect(accounts).toEqual([{ id: cash, name: "Checking" }]);
      const { error: tagError } = await ownerApi.from("tags").insert({ organization_id: org, name: "From the API" });
      expect(tagError).toBeNull();

      const viewerApi = await as(viewer);
      const { error: viewerError } = await viewerApi.from("tags").insert({ organization_id: org, name: "Nope" });
      expect(viewerError?.message).toMatch(/row-level security/);
      expect((await viewerApi.from("tags").select("name")).data).toEqual([{ name: "From the API" }]);
    } finally {
      await removeBooks(client, [org, other], [owner, viewer, stranger]);
    }
  });
});
