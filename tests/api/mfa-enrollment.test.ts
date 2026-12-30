import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseMock, fail, ok } from "./supabase-mock";

const { clientMock, challengeAndVerify } = vi.hoisted(() => ({ clientMock: vi.fn(), challengeAndVerify: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clientMock() }));
vi.mock("@/lib/auth/rate-limit", () => ({ checkRateLimit: async () => true }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { verifyMfaEnrollment } from "@/app/(dashboard)/settings/mfa-actions";

function setup(update: ReturnType<typeof ok> | ReturnType<typeof fail> = ok(null)) {
  const mock = createSupabaseMock({ tables: { user_api_tokens: { update } } });
  clientMock.mockReturnValue({
    from: mock.client.from,
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }), mfa: { challengeAndVerify } },
  });
  return mock;
}

function verify() {
  const data = new FormData();
  data.set("factorId", "f1");
  data.set("code", "123456");
  return verifyMfaEnrollment({ error: null }, data);
}

describe("turning on a second factor", () => {
  beforeEach(() => challengeAndVerify.mockReset());

  it("revokes the user's live API tokens, made without it", async () => {
    challengeAndVerify.mockResolvedValue({ error: null });
    const mock = setup();
    expect(await verify()).toEqual({ error: null });
    expect(mock.tables.user_api_tokens.update).toHaveBeenCalledWith({ revoked_at: expect.any(String) });
    expect(mock.tables.user_api_tokens.eq).toHaveBeenCalledWith("user_id", "u1");
    expect(mock.tables.user_api_tokens.is).toHaveBeenCalledWith("revoked_at", null);
  });

  it("leaves tokens alone when the code is wrong", async () => {
    challengeAndVerify.mockResolvedValue({ error: { message: "Invalid TOTP code entered" } });
    const mock = setup();
    expect(await verify()).toEqual({ error: "Invalid TOTP code entered" });
    expect(mock.tables.user_api_tokens.update).not.toHaveBeenCalled();
  });

  it("says so when the tokens couldn't be revoked", async () => {
    challengeAndVerify.mockResolvedValue({ error: null });
    setup(fail("timeout"));
    expect((await verify()).error).toMatch(/is on.*API tokens/);
  });
});
