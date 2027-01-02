// What the API returns for a journal entry.
export const ENTRY_COLUMNS =
  "id, entry_date, memo, status, source, external_id, created_at, journal_lines(id, account_id, description, debit, credit, class_id, foreign_currency, foreign_amount, exchange_rate), journal_entry_tags(tag_id)";

// An attachment, without the file itself.
export const ATTACHMENT_COLUMNS = "id, file_name, content_type, size_bytes, created_at";

// And for a bank transaction.
export const BANK_TRANSACTION_COLUMNS = "id, account_id, date, name, amount, status, journal_entry_id, cleared";
