import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaidTransaction } from "@/lib/plaid/client";
import { createSupabaseMock, fail, ok } from "./supabase-mock";

const { createAdminClientMock, importExchangeRateMock } = vi.hoisted(() => ({
  createAdminClientMock: vi.fn(),
  importExchangeRateMock: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: createAdminClientMock,
}));
// An account in the book's own currency unless a test says otherwise.
vi.mock("@/lib/bank/foreign-rate", () => ({ importExchangeRate: importExchangeRateMock }));

import { processBankTransactions, processRemovedTransactions } from "@/lib/plaid/processor";

// One rule group whose one rule books "COFFEE" to the account given.
function rulesTo(accountId: string) {
  return {
    select: ok([
      {
        id: "g-1", name: "G", priority: 10, is_active: true, stop_processing: false,
        rules: [
          {
            id: "r-1", name: "Coffee", priority: 10, is_active: true, strict: true, stop_processing: true,
            rule_triggers: [{ position: 0, field: "description", operator: "contains", value: "coffee", negate: false }],
            rule_actions: [{ position: 0, action_type: "set_category", payload: { account_id: accountId } }],
          },
        ],
      },
    ]),
  };
}

function tx(overrides: Partial<PlaidTransaction> = {}): PlaidTransaction {
  return {
    id: "txn_1",
    account_id: "acc_plaid_1",
    // Plaid sign convention: positive = money out (expense).
    amount: 42.5,
    date: "2026-01-15",
    name: "COFFEE SHOP",
    ...overrides,
  };
}

describe("processBankTransactions", () => {
  beforeEach(() => {
    createAdminClientMock.mockReset();
    importExchangeRateMock.mockReset().mockResolvedValue(null);
  });

  function existingRow(row: { status: string; amount: number; date: string }) {
    const { client, tables } = createSupabaseMock({
      tables: {
        bank_transactions: { upsert: ok([]), select: ok({ id: "bt-1", ...row }), update: ok(null) },
      },
    });
    createAdminClientMock.mockReturnValue(client);
    return { client, tables };
  }

  it("takes over a row from the bank's earlier connection instead of recording it twice", async () => {
    const { client, tables } = existingRow({ status: "matched", amount: -42.5, date: "2026-01-15" });
    // Not known under the new id; an old-connection row has the same account, date and amount.
    tables.bank_transactions.maybeSingle
      .mockResolvedValueOnce(ok(null))
      .mockResolvedValueOnce(ok({ id: "bt-old" }));

    await processBankTransactions("org-1", "bank-account-1", [tx({ id: "txn_new", account_id: "acc_new" })]);

    expect(tables.bank_transactions.neq).toHaveBeenCalledWith("external_account_id", "acc_new");
    expect(tables.bank_transactions.update).toHaveBeenCalledWith({
      external_transaction_id: "txn_new",
      external_account_id: "acc_new",
    });
    expect(tables.bank_transactions.upsert).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("prefers adopting a row with the exact matching name when relinking", async () => {
    const { tables } = existingRow({ status: "matched", amount: -42.5, date: "2026-01-15" });
    tables.bank_transactions.maybeSingle
      .mockResolvedValueOnce(ok(null))
      .mockResolvedValueOnce(ok({ id: "bt-exact-name" }));

    await processBankTransactions("org-1", "bank-account-1", [
      tx({ id: "txn_new", account_id: "acc_new", name: "TARGET PAYEE" }),
    ]);

    expect(tables.bank_transactions.eq).toHaveBeenCalledWith("name", "TARGET PAYEE");
    expect(tables.bank_transactions.update).toHaveBeenCalledWith({
      external_transaction_id: "txn_new",
      external_account_id: "acc_new",
    });
  });

  it("doesn't post a row the database matched to an already-booked transfer", async () => {
    const { client } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-2", status: "matched" }]), select: ok(null) } },
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx()]);

    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("records a $0 transaction as ignored and doesn't try to categorize it", async () => {
    const { client, tables } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-3", status: "ignored" }]) } },
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx({ amount: 0 })]);

    expect(tables.bank_transactions.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ignored" }),
      expect.anything(),
    );
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("applies Plaid's new details directly to an unreconciled transaction", async () => {
    const { client, tables } = existingRow({ status: "unreconciled", amount: -42.5, date: "2026-01-15" });

    await processBankTransactions("org-1", "bank-account-1", [
      tx({ amount: 45, name: "COFFEE SHOP #12", date: "2026-01-16" }),
    ]);

    expect(tables.bank_transactions.update).toHaveBeenCalledWith({
      date: "2026-01-16",
      name: "COFFEE SHOP #12",
      amount: -45,
    });
    expect(tables.bank_transactions.eq).toHaveBeenCalledWith("id", "bt-1");
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("holds a changed amount/date on a matched transaction, then asks the database to apply it if it safely can", async () => {
    const { client, tables } = existingRow({ status: "matched", amount: -42.5, date: "2026-01-15" });

    await processBankTransactions("org-1", "bank-account-1", [
      tx({ amount: 45, name: "COFFEE SHOP #12", date: "2026-01-16" }),
    ]);

    expect(tables.bank_transactions.update).toHaveBeenCalledWith({
      name: "COFFEE SHOP #12",
      bank_change: { amount: -45, date: "2026-01-16" },
    });
    expect(client.rpc).toHaveBeenCalledWith("apply_bank_change", { p_bank_transaction_id: "bt-1" });
  });

  it("clears the review flag when a matched transaction's amount/date match what was booked", async () => {
    const { tables } = existingRow({ status: "matched", amount: -42.5, date: "2026-01-15" });

    await processBankTransactions("org-1", "bank-account-1", [tx({ name: "COFFEE SHOP (renamed)" })]);

    expect(tables.bank_transactions.update).toHaveBeenCalledWith({
      name: "COFFEE SHOP (renamed)",
      bank_change: null,
    });
  });

  it("records the transaction first as unreconciled, sign-flipped to the internal convention", async () => {
    const { client, tables } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-1" }]) } },
      
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx({ amount: 42.5 })]);

    expect(tables.bank_transactions.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_id: "org-1",
        account_id: "bank-account-1",
        external_transaction_id: "txn_1",
        status: "unreconciled",
        journal_entry_id: null,
        amount: -42.5,
      }),
      { onConflict: "external_transaction_id", ignoreDuplicates: true },
    );
    expect(client.rpc).not.toHaveBeenCalledWith("post_journal_entry", expect.anything());
  });

  it("records the rate a row on an account in another currency is booked at", async () => {
    importExchangeRateMock.mockResolvedValue(0.00072);
    const { client, tables } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-1" }]) } },
      
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx({ amount: 42000 })]);

    expect(importExchangeRateMock).toHaveBeenCalledWith(client, "bank-account-1");
    expect(tables.bank_transactions.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ amount: -42000, exchange_rate: 0.00072 }),
      { onConflict: "external_transaction_id", ignoreDuplicates: true },
    );
  });

  it("posts a matched expense atomically (debit target, credit bank) and claims the bank transaction", async () => {
    const { client } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-1" }]) }, rule_groups: rulesTo("expense-account-1") },
      rpcs: { post_journal_entry: ok("entry-1") },
    });
    createAdminClientMock.mockReturnValue(client);

    // Positive Plaid amount = expense.
    await processBankTransactions("org-1", "bank-account-1", [tx({ amount: 42.5 })]);

    expect(client.rpc).toHaveBeenCalledWith("post_journal_entry", {
      p_org_id: "org-1",
      p_entry_date: "2026-01-15",
      p_memo: "COFFEE SHOP",
      p_lines: [
        { account_id: "expense-account-1", debit: 42.5, credit: 0, description: "COFFEE SHOP", class_id: null },
        { account_id: "bank-account-1", debit: 0, credit: 42.5, description: "COFFEE SHOP" },
      ],
      p_bank_transaction_id: "bt-1",
    });
  });

  it("posts matched income (debit bank, credit target)", async () => {
    const { client } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-2" }]) }, rule_groups: rulesTo("revenue-account-1") },
      rpcs: { post_journal_entry: ok("entry-2") },
    });
    createAdminClientMock.mockReturnValue(client);

    // Negative Plaid amount = deposit/income.
    await processBankTransactions("org-1", "bank-account-1", [tx({ id: "txn_2", amount: -1500 })]);

    expect(client.rpc).toHaveBeenCalledWith(
      "post_journal_entry",
      expect.objectContaining({
        p_lines: [
          { account_id: "bank-account-1", debit: 1500, credit: 0, description: "COFFEE SHOP" },
          { account_id: "revenue-account-1", debit: 0, credit: 1500, description: "COFFEE SHOP", class_id: null },
        ],
      }),
    );
  });

  it("leaves the transaction unreconciled (no partial entry) when posting fails", async () => {
    const { client, tables } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-3" }]) }, rule_groups: rulesTo("expense-account-1") },
      rpcs: { post_journal_entry: fail("period locked") },
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx({ id: "txn_3" })]);

    // Nothing to clean up: the RPC is one transaction, and the bank
    // transaction row stays as recorded.
    expect(tables.bank_transactions.delete).not.toHaveBeenCalled();
    expect(tables.bank_transactions.update).not.toHaveBeenCalled();
  });

  it("throws when the transaction can't be recorded, so the sync cursor isn't advanced", async () => {
    const { client } = createSupabaseMock({
      tables: { bank_transactions: { upsert: fail("connection reset") } },
    });
    createAdminClientMock.mockReturnValue(client);

    await expect(
      processBankTransactions("org-1", "bank-account-1", [tx({ id: "txn_5" })]),
    ).rejects.toThrow(/txn_5: connection reset/);
  });

  it("leaves the transaction unreconciled when the rules can't be read", async () => {
    const { client } = createSupabaseMock({
      tables: { bank_transactions: { upsert: ok([{ id: "bt-4" }]) }, rule_groups: { select: fail("function error") } },
    });
    createAdminClientMock.mockReturnValue(client);

    await processBankTransactions("org-1", "bank-account-1", [tx({ id: "txn_4" })]);

    expect(client.rpc).not.toHaveBeenCalledWith("post_journal_entry", expect.anything());
  });
});

describe("processRemovedTransactions", () => {
  beforeEach(() => {
    createAdminClientMock.mockReset();
  });

  it("deletes the bank transaction and its journal entry when both exist", async () => {
    const { client, tables } = createSupabaseMock({
      tables: {
        bank_transactions: {
          select: ok({ id: "bank-tx-1", journal_entry_id: "entry-1" }),
          delete: ok(null),
        },
        journal_entries: { delete: ok(null) },
      },
    });
    createAdminClientMock.mockReturnValue(client);

    await processRemovedTransactions([{ id: "txn_removed" }]);

    expect(tables.bank_transactions.delete).toHaveBeenCalled();
    expect(tables.journal_entries.delete).toHaveBeenCalled();
  });

  it("does nothing when the transaction was never synced", async () => {
    const { client, tables } = createSupabaseMock({
      tables: { bank_transactions: { select: ok(null) } },
    });
    createAdminClientMock.mockReturnValue(client);

    await processRemovedTransactions([{ id: "txn_unknown" }]);

    expect(tables.bank_transactions.delete).not.toHaveBeenCalled();
  });
});
