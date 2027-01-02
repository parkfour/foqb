import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { importExchangeRate } from "@/lib/bank/foreign-rate";
import { bookPendingTransfers } from "@/lib/bank/transfers";
import { categorizeByRules } from "@/lib/plaid/processor";
import { readAllRows } from "@/lib/supabase/read-all";

// Bank transactions from a program of the user's own (the API), for a book
// with no bank connection. They go through the plugins' categorizers, the
// rules and transfer matching like any feed's.

export interface NewBankTransaction {
  // The sender's own id for it: sent again, it isn't added again.
  external_id: string;
  date: string;
  name: string;
  amount: number; // negative is money out
}

// Where a row came from. A bank connected later takes these rows over
// rather than adding them twice (adoptRelinkedRow), and a statement matches
// against them.
const SOURCE = "api";

// Ids to a query: they go in its address.
const LOOKUP_CHUNK = 50;

type Refusal = { error: { code?: string; message: string } };

// Unique across every book, so it has the account in it; hashed to fit the
// column however long the sender's id is.
const transactionKey = (accountId: string, externalId: string): string =>
  `${SOURCE}:${accountId.toLowerCase()}:${createHash("sha256").update(externalId).digest("base64url")}`;

// Which of these keys are there, and the id of each one's row.
async function findKeys(supabase: SupabaseClient, keys: string[]): Promise<Map<string, string> | Refusal> {
  const found = new Map<string, string>();
  for (let i = 0; i < keys.length; i += LOOKUP_CHUNK) {
    const { data, error } = await supabase
      .from("bank_transactions")
      .select("id, external_transaction_id")
      .in("external_transaction_id", keys.slice(i, i + LOOKUP_CHUNK));
    if (error) return { error };
    for (const row of data ?? []) found.set(row.external_transaction_id as string, row.id as string);
  }
  return found;
}

// Rows the account already has from elsewhere: a statement, or a bank
// connection, which also gives the rows it takes over ids of its own. The
// same day and amount is the same transaction, as adoptRelinkedRow has it,
// the same name first, each claimed once.
async function claimExisting(
  supabase: SupabaseClient,
  accountId: string,
  rows: NewBankTransaction[],
): Promise<Map<string, string>> {
  const claims = new Map<string, string>();
  if (rows.length === 0) return claims;
  const dates = rows.map((r) => r.date).sort();
  const existing = await readAllRows<{ id: string; date: string; name: string | null; amount: number }>((from, to) =>
    supabase
      .from("bank_transactions")
      .select("id, date, name, amount")
      .eq("account_id", accountId)
      .or(`external_account_id.is.null,external_account_id.neq.${SOURCE}`)
      .gte("date", dates[0])
      .lte("date", dates[dates.length - 1])
      .order("id")
      .range(from, to),
  );
  const taken = new Set<string>();
  for (const sameName of [true, false]) {
    for (const row of rows) {
      if (claims.has(row.external_id)) continue;
      const match = existing.find(
        (e) => !taken.has(e.id) && e.date === row.date && Number(e.amount) === row.amount && (!sameName || e.name === row.name),
      );
      if (!match) continue;
      taken.add(match.id);
      claims.set(row.external_id, match.id);
    }
  }
  return claims;
}

// Returns each row's id by its external_id, and which ids are new, or the
// database's refusal. The caller has checked the rows and that the account
// is in the book.
export async function addBankTransactions(
  supabase: SupabaseClient,
  orgId: string,
  accountId: string,
  rows: NewBankTransaction[],
): Promise<{ ids: Map<string, string>; added: Set<string> } | Refusal> {
  const key = (row: NewBankTransaction) => transactionKey(accountId, row.external_id);
  const known = await findKeys(supabase, rows.map(key));
  if ("error" in known) return known;
  const claims = await claimExisting(supabase, accountId, rows.filter((row) => !known.has(key(row))));
  const fresh = rows.filter((row) => !known.has(key(row)) && !claims.has(row.external_id));

  const rate = fresh.length > 0 ? await importExchangeRate(supabase, accountId) : null;
  const { data, error } = await supabase
    .from("bank_transactions")
    .upsert(
      fresh.map((row) => ({
        organization_id: orgId,
        account_id: accountId,
        external_transaction_id: key(row),
        external_account_id: SOURCE,
        date: row.date,
        name: row.name,
        amount: row.amount,
        // Nothing to book on a $0 row, so it can't be categorized.
        status: row.amount === 0 ? "ignored" : "unreconciled",
        exchange_rate: rate,
      })),
      // The same rows sent twice at once: the second adds none.
      { onConflict: "external_transaction_id", ignoreDuplicates: true },
    )
    .select("id, date, name, amount, status");
  if (error) return { error };
  const added = (data ?? []) as { id: string; date: string; name: string; amount: number; status: string }[];
  const keyed = await findKeys(supabase, rows.map(key));
  if ("error" in keyed) return keyed;

  // They're saved: one that can't be booked waits in the feed.
  try {
    for (const row of added) {
      // Matched already: the other side of a transfer booked before.
      if (row.status === "unreconciled") await categorizeByRules(supabase, orgId, accountId, { ...row, amount: Number(row.amount) });
    }
    if (added.length > 0) await bookPendingTransfers(supabase, orgId);
  } catch (err) {
    console.error("Couldn't finish booking transactions added to account %s", accountId, err);
  }

  const ids = new Map<string, string>();
  for (const row of rows) {
    const id = keyed.get(key(row)) ?? claims.get(row.external_id);
    if (id) ids.set(row.external_id, id);
  }
  return { ids, added: new Set(added.map((row) => row.id)) };
}
