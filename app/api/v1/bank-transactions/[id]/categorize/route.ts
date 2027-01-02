import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { submitSplitTransaction, type SplitLineInput } from "@/lib/transactions/split";

const TX_COLUMNS = "id, account_id, date, name, amount, status, journal_entry_id, cleared";

function parseTagIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw badRequest("tag_ids must be an array of tag ids");
  const unique = new Set<string>();
  for (const id of raw) {
    if (!isUuid(id)) throw badRequest("Every entry in tag_ids must be a tag id");
    unique.add(id);
  }
  return [...unique];
}

function parseSplits(raw: unknown): SplitLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw badRequest("splits must be a non-empty array of { account_id, amount }");
  }
  return raw.map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw badRequest(`splits[${i}] must be an object`);
    }
    const line = item as Record<string, unknown>;
    if (!isUuid(line.account_id)) throw badRequest(`splits[${i}].account_id must be an account id`);
    const amount = Number(line.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw badRequest(`splits[${i}].amount must be a positive number`);
    }
    if (line.class_id !== undefined && line.class_id !== null && !isUuid(line.class_id)) {
      throw badRequest(`splits[${i}].class_id must be a class id`);
    }
    if (line.memo !== undefined && line.memo !== null && typeof line.memo !== "string") {
      throw badRequest(`splits[${i}].memo must be a string`);
    }
    return {
      account_id: line.account_id,
      amount,
      memo: (line.memo as string | null | undefined) ?? null,
      class_id: (line.class_id as string | null | undefined) ?? null,
    };
  });
}

// POST /api/v1/bank-transactions/:id/categorize
// Categorize or split an unreconciled bank transaction, or change the
// category of a matched one (recategorize_bank_transaction). exchange_rate
// is for a row on an account in another currency that has no rate yet.
export const POST = apiRoute(async (ctx) => {
  const id = ctx.params.id;
  if (!isUuid(id)) throw badRequest("Not a bank transaction id");

  const body = await ctx.json();
  const hasSplits = body.splits !== undefined;
  const hasAccount = body.account_id !== undefined;
  if (hasSplits === hasAccount) {
    throw badRequest("Send either account_id or splits, not both");
  }
  const tagIds = parseTagIds(body.tag_ids);
  const rate = body.exchange_rate ?? null;
  if (rate !== null && !(typeof rate === "number" && Number.isFinite(rate) && rate > 0)) {
    throw badRequest("exchange_rate is a number above zero: the book's currency per unit of the account's");
  }

  const { data: tx, error: txError } = await ctx.caller.supabase
    .from("bank_transactions")
    .select("id, organization_id, account_id, amount, status, accounts(currency), organizations(currency)")
    .eq("id", id)
    .maybeSingle();
  if (txError) throw fromDatabase(txError);
  if (!tx) throw new ApiError(404, "not_found", "Bank transaction not found");

  if (tx.status === "ignored") {
    throw new ApiError(409, "not_unreconciled", "Re-open an ignored transaction before categorizing it");
  }

  // Before anything is booked: a wrong tag found afterwards would answer
  // "rejected" for a transaction that had in fact been categorized.
  if (tagIds.length > 0) {
    const { data: tags, error } = await ctx.caller.supabase
      .from("tags")
      .select("id")
      .eq("organization_id", tx.organization_id)
      .in("id", tagIds);
    if (error) throw fromDatabase(error);
    if (tags.length !== tagIds.length) throw badRequest("tag_ids has a tag that isn't in this book");
  }

  if (tx.status === "matched") {
    if (hasSplits) {
      throw new ApiError(409, "already_matched", "Re-open this transaction before splitting it");
    }
    const unchangeable = ["class_id", "memo", "exchange_rate"].filter((field) => (body[field] ?? null) !== null);
    if (unchangeable.length > 0) {
      throw new ApiError(
        409,
        "already_matched",
        `Only the category and tags of a categorized transaction can be changed; re-open it to set ${unchangeable.join(", ")}`,
      );
    }
    if (!isUuid(body.account_id)) throw badRequest("account_id must be an account id");
    const { error: recatError } = await ctx.caller.supabase.rpc("recategorize_bank_transaction", {
      p_bank_transaction_id: id,
      p_account_id: body.account_id,
    });
    if (recatError) throw fromDatabase(recatError);
  } else {
    let splits: SplitLineInput[];
    if (hasSplits) {
      splits = parseSplits(body.splits);
    } else {
      if (!isUuid(body.account_id)) throw badRequest("account_id must be an account id");
      if (body.class_id !== undefined && body.class_id !== null && !isUuid(body.class_id)) {
        throw badRequest("class_id must be a class id");
      }
      if (body.memo !== undefined && body.memo !== null && typeof body.memo !== "string") {
        throw badRequest("memo must be a string");
      }
      splits = [
        {
          account_id: body.account_id,
          amount: Math.round(Math.abs(Number(tx.amount)) * 100) / 100,
          memo: (body.memo as string | null | undefined) ?? null,
          class_id: (body.class_id as string | null | undefined) ?? null,
        },
      ];
    }

    if (rate !== null) {
      const { accounts: account, organizations: book } = tx as unknown as Record<"accounts" | "organizations", { currency: string | null } | null>;
      if (!account?.currency || account.currency === book?.currency) {
        throw badRequest("exchange_rate is only for an account in another currency");
      }
    }

    const result = await submitSplitTransaction(ctx.caller.supabase, id, splits, rate);
    if (!result.success) {
      const msg = result.error ?? "Couldn't categorize bank transaction";
      throw fromDatabase({ message: msg });
    }
  }

  const { data: updated, error: readError } = await ctx.caller.supabase
    .from("bank_transactions")
    .select(TX_COLUMNS)
    .eq("id", id)
    .single();
  if (readError) throw fromDatabase(readError);

  if (tagIds.length > 0 && updated.journal_entry_id) {
    const { error: tagError } = await ctx.caller.supabase.from("journal_entry_tags").upsert(
      tagIds.map((tagId) => ({
        organization_id: tx.organization_id,
        journal_entry_id: updated.journal_entry_id,
        tag_id: tagId,
      })),
      { onConflict: "journal_entry_id,tag_id", ignoreDuplicates: true },
    );
    if (tagError) throw fromDatabase(tagError);
  }

  return { data: updated };
});
