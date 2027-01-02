-- ============================================================================
-- A bank transaction booked onto a new entry keeps its receipts, whether
-- it's re-booked in one step (re-categorized, a rule, a bank change applied)
-- or re-opened and then categorized again. Its attachments used to stay on
-- the voided entry, so the transaction looked like it had none.
--
-- They're moved, not copied: the files are in the rows, and a voided entry
-- has no use for a second copy. Only from a voided entry, so one that's
-- still on the books never loses its own.
-- ============================================================================

-- The voided entry a re-opened transaction was on, until it's booked again.
-- No foreign key on purpose: a second one to journal_entries would make
-- every PostgREST embed between the two tables ambiguous. An entry since
-- deleted just matches nothing.
alter table bank_transactions add column reopened_entry_id uuid;

create or replace function carry_entry_attachments()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.journal_entry_id is null then
    new.reopened_entry_id := old.journal_entry_id;
    return new;
  end if;

  -- Within the transaction's own book: reopened_entry_id is a column a
  -- writer can set, and this runs past row-level security.
  update attachments a
     set journal_entry_id = new.journal_entry_id
    from journal_entries je
   where je.id = coalesce(old.journal_entry_id, old.reopened_entry_id)
     and je.organization_id = new.organization_id
     and je.status = 'void'
     and a.journal_entry_id = je.id;
  new.reopened_entry_id := null;
  return new;
end;
$$;

revoke execute on function carry_entry_attachments() from public, anon, authenticated;

create trigger trg_carry_entry_attachments before update of journal_entry_id on bank_transactions
  for each row
  when (old.journal_entry_id is distinct from new.journal_entry_id)
  execute function carry_entry_attachments();

-- ----------------------------------------------------------------------------
-- post_journal_entry for a bank transaction in another currency, at a rate
-- given with it. In one transaction, so a booking that's refused doesn't
-- leave its rate on the row for the next one to use.
-- ----------------------------------------------------------------------------

create or replace function post_bank_transaction_at_rate(
  p_org_id uuid,
  p_entry_date date,
  p_memo text,
  p_lines jsonb,
  p_bank_transaction_id uuid,
  p_exchange_rate numeric
)
returns uuid
language plpgsql
set search_path = public
as $$
begin
  update bank_transactions
     set exchange_rate = p_exchange_rate
   where id = p_bank_transaction_id and organization_id = p_org_id and status = 'unreconciled';
  return post_journal_entry(p_org_id, p_entry_date, p_memo, p_lines, p_bank_transaction_id);
end;
$$;

revoke execute on function post_bank_transaction_at_rate(uuid, date, text, jsonb, uuid, numeric) from public, anon;
