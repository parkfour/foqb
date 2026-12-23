// What the API returns for a journal entry.
export const ENTRY_COLUMNS =
  "id, entry_date, memo, status, source, external_id, created_at, journal_lines(id, account_id, description, debit, credit, class_id, foreign_currency, foreign_amount, exchange_rate), journal_entry_tags(tag_id)";
