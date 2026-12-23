-- ============================================================================
-- Household budgeting, the rest of it:
--
-- Piggy banks (savings goals): money in an asset account set aside for
-- something ("New car", "Emergency fund"). Only an earmark: no journal
-- entries. A goal's saved amount is the sum of its events; an event can
-- point at the transfer entry that moved the money, for the record.
--
-- Recurring journal entries: a paycheck's split, rent, a monthly transfer,
-- posted (or left as a draft to look over) on a schedule by the recurring
-- job. The schedule (lib/recurring/schedule.ts) works out each next date;
-- post_recurring_journal_entry posts one date and moves the template on in
-- one transaction, so the job and "Generate now" can't both post it.
--
-- Expected bills: what should go out each month (rent, the power bill), to
-- see what's paid and what's still to come, and a month-end forecast.
--
-- Moving money between budget envelopes in one step.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Piggy banks
-- ----------------------------------------------------------------------------

create table piggy_banks (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  account_id       uuid not null references accounts (id) on delete cascade,
  name             varchar(100) not null check (length(trim(name)) > 0),
  target_amount    numeric(14, 2) check (target_amount > 0),
  target_date      date,
  notes            text,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);
create index idx_piggy_banks_org on piggy_banks (organization_id);

create trigger trg_same_org before insert or update of organization_id, account_id
  on piggy_banks for each row
  execute function enforce_same_org('self', 'account_id', 'accounts');

-- Money is set aside in an asset account (checking, savings, a brokerage).
create or replace function check_piggy_bank_account()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from accounts where id = new.account_id and type = 'asset') then
    raise exception 'A savings goal is kept in an asset account';
  end if;
  return new;
end;
$$;

create trigger trg_check_piggy_bank_account before insert or update of account_id on piggy_banks
  for each row execute function check_piggy_bank_account();

create table piggy_bank_events (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations (id) on delete cascade,
  piggy_bank_id     uuid not null references piggy_banks (id) on delete cascade,
  -- Positive: set aside; negative: taken back out.
  amount            numeric(14, 2) not null check (amount <> 0),
  event_date        date not null,
  journal_entry_id  uuid references journal_entries (id) on delete set null,
  notes             text,
  created_at        timestamptz not null default now()
);
create index idx_piggy_bank_events_bank on piggy_bank_events (piggy_bank_id, event_date);

create trigger trg_same_org before insert or update of organization_id, piggy_bank_id, journal_entry_id
  on piggy_bank_events for each row
  execute function enforce_same_org('self', 'piggy_bank_id', 'piggy_banks', 'journal_entry_id', 'journal_entries');

-- A goal can't hold less than nothing.
create or replace function check_piggy_bank_balance()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_id uuid := coalesce(new.piggy_bank_id, old.piggy_bank_id);
begin
  if (select coalesce(sum(amount), 0) from piggy_bank_events where piggy_bank_id = v_id) < 0 then
    raise exception 'That takes out more than the goal has saved';
  end if;
  return null;
end;
$$;

create constraint trigger trg_check_piggy_bank_balance after insert or update or delete on piggy_bank_events
  deferrable initially deferred
  for each row execute function check_piggy_bank_balance();

-- ----------------------------------------------------------------------------
-- Recurring journal entries
-- ----------------------------------------------------------------------------

create table recurring_journal_entries (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  name             varchar(100) not null check (length(trim(name)) > 0),
  memo             text,
  frequency        varchar(20) not null check (frequency in ('weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'yearly')),
  next_date        date not null,
  end_date         date,
  -- The day of the month the schedule keeps to (a monthly entry on the
  -- 31st stays on the last day of shorter months, then back on the 31st).
  anchor_day       smallint not null check (anchor_day between 1 and 31),
  -- Posted when due, or left as a draft on Journal Entries to post by hand.
  auto_post        boolean not null default true,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  check (end_date is null or end_date >= next_date or not is_active)
);
create index idx_recurring_journal_entries_due on recurring_journal_entries (next_date) where is_active;

create table recurring_journal_entry_lines (
  id                          uuid primary key default gen_random_uuid(),
  organization_id             uuid not null references organizations (id) on delete cascade,
  recurring_journal_entry_id  uuid not null references recurring_journal_entries (id) on delete cascade,
  account_id                  uuid not null references accounts (id),
  description                 text,
  debit                       numeric(14, 2) not null default 0 check (debit >= 0),
  credit                      numeric(14, 2) not null default 0 check (credit >= 0),
  class_id                    uuid references classes (id),
  check ((debit > 0) <> (credit > 0))
);
create index idx_recurring_journal_entry_lines_entry on recurring_journal_entry_lines (recurring_journal_entry_id);

create trigger trg_same_org before insert or update of organization_id, recurring_journal_entry_id, account_id, class_id
  on recurring_journal_entry_lines for each row
  execute function enforce_same_org('self', 'recurring_journal_entry_id', 'recurring_journal_entries',
    'account_id', 'accounts', 'class_id', 'classes');

-- Posts the template's entry for p_date (its next date) and moves it on to
-- p_next, or switches it off past its end date. Refused if another run
-- already posted that date. The entry carries source 'recurring' and the
-- template and date as its external id, so a date can't be posted twice.
create or replace function post_recurring_journal_entry(p_template_id uuid, p_date date, p_next date)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  t recurring_journal_entries%rowtype;
  v_debit numeric;
  v_credit numeric;
  v_entry uuid;
begin
  select * into t from recurring_journal_entries where id = p_template_id for update;
  if not found then
    raise exception 'Recurring entry not found';
  end if;
  if auth.uid() is not null and not is_org_writer(t.organization_id) then
    raise exception 'You can''t post this book''s entries';
  end if;
  if not t.is_active or t.next_date <> p_date then
    raise exception 'This entry was just posted';
  end if;
  if t.end_date is not null and p_date > t.end_date then
    raise exception 'This recurring entry has ended';
  end if;
  if p_next <= p_date then
    raise exception 'The next date must come after this one';
  end if;

  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into v_debit, v_credit
    from recurring_journal_entry_lines where recurring_journal_entry_id = t.id;
  if v_debit = 0 or v_debit <> v_credit then
    raise exception 'The recurring entry''s lines don''t balance';
  end if;

  insert into journal_entries (organization_id, entry_date, memo, status, created_by, source, external_id)
  values (t.organization_id, p_date, coalesce(nullif(trim(t.memo), ''), t.name), 'draft', auth.uid(),
          'recurring', t.id::text || ':' || p_date::text)
  returning id into v_entry;

  insert into journal_lines (journal_entry_id, account_id, description, debit, credit, class_id)
  select v_entry, account_id, description, debit, credit, class_id
    from recurring_journal_entry_lines where recurring_journal_entry_id = t.id;

  if t.auto_post then
    update journal_entries set status = 'posted' where id = v_entry;
  end if;

  update recurring_journal_entries
     set next_date = p_next,
         is_active = t.end_date is null or p_next <= t.end_date
   where id = t.id;
  return v_entry;
end;
$$;

revoke execute on function post_recurring_journal_entry(uuid, date, date) from public, anon;

-- ----------------------------------------------------------------------------
-- Expected bills
-- ----------------------------------------------------------------------------

create table expected_bills (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  name             varchar(100) not null check (length(trim(name)) > 0),
  -- A bank transaction whose description contains this pays it.
  match_text       varchar(255) not null check (length(trim(match_text)) > 0),
  min_amount       numeric(14, 2) not null check (min_amount >= 0),
  max_amount       numeric(14, 2) not null,
  frequency        varchar(20) not null check (frequency in ('weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'yearly')),
  -- One date it's due; the schedule runs on from it.
  anchor_date      date not null,
  expected_day     smallint generated always as (extract(day from anchor_date)::smallint) stored,
  -- Paid from this account, or any.
  account_id       uuid references accounts (id) on delete set null,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  check (max_amount >= min_amount)
);
create index idx_expected_bills_org on expected_bills (organization_id);

create trigger trg_same_org before insert or update of organization_id, account_id
  on expected_bills for each row
  execute function enforce_same_org('self', 'account_id', 'accounts');

-- ----------------------------------------------------------------------------
-- Row-level security: members read, owners and accountants write.
-- ----------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['piggy_banks', 'piggy_bank_events', 'recurring_journal_entries', 'recurring_journal_entry_lines', 'expected_bills'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "Members can view %1$s" on %1$I for select using (organization_id in (select get_user_org_ids()))', t);
    execute format('create policy "Writers can insert %1$s" on %1$I for insert with check (is_org_writer(organization_id))', t);
    execute format('create policy "Writers can update %1$s" on %1$I for update using (is_org_writer(organization_id)) with check (is_org_writer(organization_id))', t);
    execute format('create policy "Writers can delete %1$s" on %1$I for delete using (is_org_writer(organization_id))', t);
    execute format('create policy "Require MFA when enrolled" on %I as restrictive to authenticated using ((select mfa_satisfied())) with check ((select mfa_satisfied()))', t);
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- Saving a recurring entry with its lines in one go (new when p_entry has
-- no id). Runs as the caller, so row-level security decides.
-- ----------------------------------------------------------------------------

create or replace function save_recurring_journal_entry(p_org_id uuid, p_entry jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_id uuid := (p_entry->>'id')::uuid;
  v_debit numeric;
  v_credit numeric;
begin
  select coalesce(sum(coalesce((l->>'debit')::numeric, 0)), 0), coalesce(sum(coalesce((l->>'credit')::numeric, 0)), 0)
    into v_debit, v_credit
    from jsonb_array_elements(coalesce(p_entry->'lines', '[]'::jsonb)) l;
  if v_debit = 0 or v_debit <> v_credit then
    raise exception 'The lines must balance: debits % and credits %', v_debit, v_credit;
  end if;

  if v_id is null then
    insert into recurring_journal_entries (organization_id, name, memo, frequency, next_date, end_date, anchor_day, auto_post)
    values (p_org_id, p_entry->>'name', p_entry->>'memo', p_entry->>'frequency', (p_entry->>'next_date')::date,
            (p_entry->>'end_date')::date, extract(day from (p_entry->>'next_date')::date)::smallint,
            coalesce((p_entry->>'auto_post')::boolean, true))
    returning id into v_id;
  else
    update recurring_journal_entries
       set name = p_entry->>'name', memo = p_entry->>'memo', frequency = p_entry->>'frequency',
           next_date = (p_entry->>'next_date')::date, end_date = (p_entry->>'end_date')::date,
           anchor_day = extract(day from (p_entry->>'next_date')::date)::smallint,
           auto_post = coalesce((p_entry->>'auto_post')::boolean, auto_post), is_active = true
     where id = v_id and organization_id = p_org_id;
    if not found then
      raise exception 'Recurring entry not found';
    end if;
    delete from recurring_journal_entry_lines where recurring_journal_entry_id = v_id;
  end if;

  insert into recurring_journal_entry_lines (organization_id, recurring_journal_entry_id, account_id, description, debit, credit, class_id)
  select p_org_id, v_id, (l->>'account_id')::uuid, nullif(trim(l->>'description'), ''),
         coalesce((l->>'debit')::numeric, 0), coalesce((l->>'credit')::numeric, 0), nullif(l->>'class_id', '')::uuid
    from jsonb_array_elements(p_entry->'lines') l;
  return v_id;
end;
$$;

revoke execute on function save_recurring_journal_entry(uuid, jsonb) from public, anon;

-- ----------------------------------------------------------------------------
-- Moving budgeted money from one envelope to another for a month, both
-- changes or neither. The envelope it comes from can't go below zero.
-- ----------------------------------------------------------------------------

create or replace function move_budget_amount(p_org_id uuid, p_year_month text, p_from uuid, p_to uuid, p_amount numeric)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not is_org_writer(p_org_id) then
    raise exception 'You can''t change this book''s budget';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Move an amount above zero';
  end if;
  if p_from = p_to then
    raise exception 'Choose two different envelopes';
  end if;

  update monthly_budgets
     set budgeted_amount = budgeted_amount - p_amount, updated_at = now()
   where organization_id = p_org_id and account_id = p_from and year_month = p_year_month
     and budgeted_amount >= p_amount;
  if not found then
    raise exception 'That envelope doesn''t have that much budgeted this month';
  end if;

  insert into monthly_budgets (organization_id, account_id, year_month, budgeted_amount)
  values (p_org_id, p_to, p_year_month, p_amount)
  on conflict (organization_id, account_id, year_month)
  do update set budgeted_amount = monthly_budgets.budgeted_amount + excluded.budgeted_amount, updated_at = now();
end;
$$;

revoke execute on function move_budget_amount(uuid, text, uuid, uuid, numeric) from public, anon;

-- ----------------------------------------------------------------------------
-- restore_organization as of 20260101000102, with savings goals and their
-- events, recurring journal entries and expected bills.
-- ----------------------------------------------------------------------------
create or replace function restore_organization(p_snapshot jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in to restore a backup';
  end if;

  -- A restored book's entries and bank rows aren't news to plugins
  -- (plugin_events, 20260101000097).
  perform set_config('foqb.restoring', 'on', true);

  v_org_id := (p_snapshot->'organization'->>'id')::uuid;
  if v_org_id is null then
    raise exception 'This backup file is missing its organization id';
  end if;

  -- coalesce() on the not-null-with-a-default columns: a hand-edited or
  -- truncated upload might omit one of these, and falling back to the
  -- schema's own default is safer than a raw not-null-constraint error.
  insert into organizations (id, name, status, period_lock_date, inventory_enabled, use_account_codes, tax_form, default_tax_rate, workspace_type, timezone, currency, reconcile_nag_days, created_at)
  select id, name, 'active', null, coalesce(inventory_enabled, false),
    coalesce(use_account_codes, true), coalesce(tax_form, 'none'), default_tax_rate, coalesce(workspace_type, 'business'), timezone, coalesce(currency, 'USD'), coalesce(reconcile_nag_days, 40), coalesce(created_at, now())
  from jsonb_to_recordset(jsonb_build_array(p_snapshot->'organization')) as x(
    id uuid, name text, period_lock_date date, inventory_enabled boolean,
    use_account_codes boolean, tax_form varchar, default_tax_rate numeric, workspace_type text, timezone text, currency text, reconcile_nag_days int, created_at timestamptz
  );

  insert into organization_members (organization_id, user_id, role)
  values (v_org_id, auth.uid(), 'owner');

  insert into accounts (id, organization_id, account_number, name, type, description, is_active, tax_line_id, external_account_id, budget_rollover, currency)
  select id, v_org_id, account_number, name, type, description, is_active, tax_line_id, external_account_id, coalesce(budget_rollover, false), currency
  from jsonb_to_recordset(coalesce(p_snapshot->'accounts', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, account_number varchar, name varchar, type account_type,
    description text, is_active boolean, tax_line_id uuid, external_account_id text, budget_rollover boolean, currency varchar
  );

  update organizations o
    set ar_account_id = (p_snapshot->'organization'->>'ar_account_id')::uuid,
        ap_account_id = (p_snapshot->'organization'->>'ap_account_id')::uuid,
        tax_payable_account_id = (p_snapshot->'organization'->>'tax_payable_account_id')::uuid
    where o.id = v_org_id;

  insert into bank_reconciliations (id, organization_id, account_id, statement_date, statement_ending_balance, status, created_by, created_at, completed_at)
  select id, v_org_id, account_id, statement_date, statement_ending_balance, status, created_by, coalesce(created_at, now()), completed_at
  from jsonb_to_recordset(coalesce(p_snapshot->'bank_reconciliations', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, account_id uuid, statement_date date, statement_ending_balance numeric,
    status varchar, created_by uuid, created_at timestamptz, completed_at timestamptz
  );

  insert into sales_tax_rates (id, organization_id, name, rate, account_id, is_active, created_at)
  select id, v_org_id, name, rate, account_id, coalesce(is_active, true), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'sales_tax_rates', '[]'::jsonb)) as x(
    id uuid, name varchar, rate numeric, account_id uuid, is_active boolean, created_at timestamptz
  );

  insert into customers (id, organization_id, name, email, phone, billing_address, is_active, created_at)
  select id, v_org_id, name, email, phone, billing_address, is_active, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'customers', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, name varchar, email varchar, phone varchar,
    billing_address text, is_active boolean, created_at timestamptz
  );

  insert into vendors (id, organization_id, name, email, phone, address, is_active, is_1099, created_at)
  select id, v_org_id, name, email, phone, address, is_active, coalesce(is_1099, false), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'vendors', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, name varchar, email varchar, phone varchar,
    address text, is_active boolean, is_1099 boolean, created_at timestamptz
  );

  insert into items (id, organization_id, name, description, income_account_id, sale_price, track_quantity, quantity_on_hand, is_active, created_at, inventory_account_id, cogs_account_id, unit_cost)
  select id, v_org_id, name, description, income_account_id, sale_price, track_quantity, quantity_on_hand, is_active, coalesce(created_at, now()), inventory_account_id, cogs_account_id, coalesce(unit_cost, 0)
  from jsonb_to_recordset(coalesce(p_snapshot->'items', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, name varchar, description text, income_account_id uuid,
    sale_price numeric, track_quantity boolean, quantity_on_hand numeric, is_active boolean, created_at timestamptz,
    inventory_account_id uuid, cogs_account_id uuid, unit_cost numeric
  );

  insert into inventory_items (id, organization_id, sku, name, quantity_on_hand, unit_cost, asset_account_id, is_active, created_at)
  select id, v_org_id, sku, name, quantity_on_hand, unit_cost, asset_account_id, is_active, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'inventory_items', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, sku varchar, name varchar, quantity_on_hand numeric,
    unit_cost numeric, asset_account_id uuid, is_active boolean, created_at timestamptz
  );

  insert into fixed_assets (id, organization_id, name, asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, purchase_date, cost, salvage_value, useful_life_months, accumulated_months, next_depreciation_date, is_active, created_at)
  select id, v_org_id, name, asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, purchase_date, cost, salvage_value, useful_life_months, accumulated_months, next_depreciation_date, is_active, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'fixed_assets', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, name text, asset_account_id uuid, accumulated_depreciation_account_id uuid,
    depreciation_expense_account_id uuid, purchase_date date, cost numeric, salvage_value numeric,
    useful_life_months int, accumulated_months int, next_depreciation_date date, is_active boolean, created_at timestamptz
  );

  -- As drafts first, so their lines can be added (lines of a posted entry
  -- can't be); each gets its saved status once its lines are in.
  insert into journal_entries (id, organization_id, entry_date, memo, status, created_by, created_at, source, external_id)
  select id, v_org_id, entry_date, memo, 'draft', created_by, coalesce(created_at, now()), source, external_id
  from jsonb_to_recordset(coalesce(p_snapshot->'journal_entries', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, entry_date date, memo text, status varchar, created_by uuid, created_at timestamptz,
    source text, external_id text
  );

  insert into classes (id, organization_id, name, is_active, created_at)
  select id, v_org_id, name, coalesce(is_active, true), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'classes', '[]'::jsonb)) as x(
    id uuid, name varchar, is_active boolean, created_at timestamptz
  );

  insert into journal_lines (id, journal_entry_id, account_id, description, debit, credit, reconciliation_id, cleared, class_id, foreign_amount, exchange_rate)
  select x.id, (je.entry->>'id')::uuid, x.account_id, x.description, x.debit, x.credit, x.reconciliation_id, coalesce(x.cleared, false), x.class_id, x.foreign_amount, x.exchange_rate
  from jsonb_array_elements(coalesce(p_snapshot->'journal_entries', '[]'::jsonb)) as je(entry),
       jsonb_to_recordset(coalesce(je.entry->'journal_lines', '[]'::jsonb)) as x(
         id uuid, journal_entry_id uuid, account_id uuid, description text,
         debit numeric, credit numeric, reconciliation_id uuid, cleared boolean, class_id uuid,
         foreign_amount numeric, exchange_rate numeric
       );

  -- Now the saved status (the balance check runs on posting).
  update journal_entries je set status = x.status
  from jsonb_to_recordset(coalesce(p_snapshot->'journal_entries', '[]'::jsonb)) as x(id uuid, status varchar)
  where je.id = x.id and je.organization_id = v_org_id and x.status is distinct from 'draft';

  insert into bank_transactions (id, organization_id, account_id, external_transaction_id, external_account_id, date, name, amount, status, journal_entry_id, cleared, exchange_rate)
  select id, v_org_id, account_id, external_transaction_id, external_account_id, date, name, amount, status, journal_entry_id, coalesce(cleared, false), exchange_rate
  from jsonb_to_recordset(coalesce(p_snapshot->'bank_transactions', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, account_id uuid, external_transaction_id varchar, external_account_id varchar,
    date date, name varchar, amount numeric, status varchar, journal_entry_id uuid, cleared boolean, exchange_rate numeric
  );

  insert into invoices (id, organization_id, customer_id, invoice_number, invoice_date, due_date, status, journal_entry_id, created_at, tax_rate, tax_amount)
  select id, v_org_id, customer_id, invoice_number, invoice_date, due_date, status, journal_entry_id, coalesce(created_at, now()), tax_rate, tax_amount
  from jsonb_to_recordset(coalesce(p_snapshot->'invoices', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, customer_id uuid, invoice_number varchar, invoice_date date, due_date date,
    status varchar, journal_entry_id uuid, created_at timestamptz, tax_rate numeric, tax_amount numeric
  );

  insert into invoice_lines (id, invoice_id, description, account_id, quantity, unit_price, amount, item_id)
  select x.id, (inv.entry->>'id')::uuid, x.description, x.account_id, x.quantity, x.unit_price, x.amount, x.item_id
  from jsonb_array_elements(coalesce(p_snapshot->'invoices', '[]'::jsonb)) as inv(entry),
       jsonb_to_recordset(coalesce(inv.entry->'invoice_lines', '[]'::jsonb)) as x(
         id uuid, invoice_id uuid, description text, account_id uuid,
         quantity numeric, unit_price numeric, amount numeric, item_id uuid
       );

  insert into invoice_taxes (id, organization_id, invoice_id, tax_rate_id, name, rate, amount, account_id)
  select x.id, v_org_id, (inv.entry->>'id')::uuid, x.tax_rate_id, x.name, x.rate, x.amount, x.account_id
  from jsonb_array_elements(coalesce(p_snapshot->'invoices', '[]'::jsonb)) as inv(entry),
       jsonb_to_recordset(coalesce(inv.entry->'invoice_taxes', '[]'::jsonb)) as x(
         id uuid, tax_rate_id uuid, name varchar, rate numeric, amount numeric, account_id uuid
       );

  insert into bills (id, organization_id, vendor_id, bill_number, bill_date, due_date, status, journal_entry_id, created_at)
  select id, v_org_id, vendor_id, bill_number, bill_date, due_date, status, journal_entry_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'bills', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, vendor_id uuid, bill_number varchar, bill_date date, due_date date,
    status varchar, journal_entry_id uuid, created_at timestamptz
  );

  insert into bill_lines (id, bill_id, description, account_id, quantity, unit_price, amount, item_id)
  select x.id, (b.entry->>'id')::uuid, x.description, x.account_id, x.quantity, x.unit_price, x.amount, x.item_id
  from jsonb_array_elements(coalesce(p_snapshot->'bills', '[]'::jsonb)) as b(entry),
       jsonb_to_recordset(coalesce(b.entry->'bill_lines', '[]'::jsonb)) as x(
         id uuid, bill_id uuid, description text, account_id uuid,
         quantity numeric, unit_price numeric, amount numeric, item_id uuid
       );

  insert into inventory_moves (id, organization_id, item_id, journal_entry_id, quantity, unit_cost, created_at)
  select id, v_org_id, item_id, journal_entry_id, quantity, unit_cost, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'inventory_moves', '[]'::jsonb)) as x(
    id uuid, item_id uuid, journal_entry_id uuid, quantity numeric, unit_cost numeric, created_at timestamptz
  );

  insert into credit_memos (id, organization_id, customer_id, memo_number, memo_date, reason, total, ar_account_id, journal_entry_id, created_at)
  select id, v_org_id, customer_id, memo_number, memo_date, reason, total, ar_account_id, journal_entry_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'credit_memos', '[]'::jsonb)) as x(
    id uuid, customer_id uuid, memo_number varchar, memo_date date, reason text, total numeric,
    ar_account_id uuid, journal_entry_id uuid, created_at timestamptz
  );

  insert into credit_memo_lines (id, organization_id, credit_memo_id, account_id, description, amount)
  select x.id, v_org_id, x.credit_memo_id, x.account_id, x.description, x.amount
  from jsonb_array_elements(coalesce(p_snapshot->'credit_memos', '[]'::jsonb)) as cm(entry),
       jsonb_to_recordset(coalesce(cm.entry->'credit_memo_lines', '[]'::jsonb)) as x(
         id uuid, credit_memo_id uuid, account_id uuid, description text, amount numeric
       );

  insert into invoice_payments (id, organization_id, invoice_id, payment_date, amount, deposit_account_id, journal_entry_id, created_at, bank_transaction_id, credit_memo_id)
  select id, v_org_id, invoice_id, payment_date, amount, deposit_account_id, journal_entry_id, coalesce(created_at, now()), bank_transaction_id, credit_memo_id
  from jsonb_to_recordset(coalesce(p_snapshot->'invoice_payments', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, invoice_id uuid, payment_date date, amount numeric,
    deposit_account_id uuid, journal_entry_id uuid, created_at timestamptz, bank_transaction_id uuid, credit_memo_id uuid
  );

  insert into bill_payments (id, organization_id, bill_id, payment_date, amount, payment_account_id, journal_entry_id, created_at, bank_transaction_id)
  select id, v_org_id, bill_id, payment_date, amount, payment_account_id, journal_entry_id, coalesce(created_at, now()), bank_transaction_id
  from jsonb_to_recordset(coalesce(p_snapshot->'bill_payments', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, bill_id uuid, payment_date date, amount numeric,
    payment_account_id uuid, journal_entry_id uuid, created_at timestamptz, bank_transaction_id uuid
  );

  insert into estimates (id, organization_id, customer_id, estimate_number, estimate_date, expiry_date, status, tax_rate, tax_rate_ids, notes, invoice_id, created_at)
  select id, v_org_id, customer_id, estimate_number, estimate_date, expiry_date, coalesce(status, 'open'), coalesce(tax_rate, 0), coalesce(tax_rate_ids, '{}'), notes, invoice_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'estimates', '[]'::jsonb)) as x(
    id uuid, customer_id uuid, estimate_number varchar, estimate_date date, expiry_date date, status varchar,
    tax_rate numeric, tax_rate_ids uuid[], notes text, invoice_id uuid, created_at timestamptz
  );

  insert into estimate_lines (id, organization_id, estimate_id, item_id, account_id, description, quantity, unit_price)
  select x.id, v_org_id, x.estimate_id, x.item_id, x.account_id, x.description, x.quantity, x.unit_price
  from jsonb_array_elements(coalesce(p_snapshot->'estimates', '[]'::jsonb)) as est(entry),
       jsonb_to_recordset(coalesce(est.entry->'estimate_lines', '[]'::jsonb)) as x(
         id uuid, estimate_id uuid, item_id uuid, account_id uuid, description text, quantity numeric, unit_price numeric
       );

  insert into mileage_trips (id, organization_id, trip_date, miles, rate, purpose, start_place, end_place, vehicle, journal_entry_id, created_by, created_at)
  select id, v_org_id, trip_date, miles, rate, purpose, start_place, end_place, vehicle, journal_entry_id, created_by, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'mileage_trips', '[]'::jsonb)) as x(
    id uuid, trip_date date, miles numeric, rate numeric, purpose text, start_place text, end_place text,
    vehicle text, journal_entry_id uuid, created_by uuid, created_at timestamptz
  );

  insert into time_entries (id, organization_id, user_id, customer_id, item_id, work_date, hours, description, billable, rate, invoice_id, created_at)
  select id, v_org_id, user_id, customer_id, item_id, work_date, hours, description, coalesce(billable, true), rate, invoice_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'time_entries', '[]'::jsonb)) as x(
    id uuid, user_id uuid, customer_id uuid, item_id uuid, work_date date, hours numeric, description text,
    billable boolean, rate numeric, invoice_id uuid, created_at timestamptz
  );

  insert into securities (id, organization_id, symbol, name, created_at)
  select id, v_org_id, symbol, name, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'securities', '[]'::jsonb)) as x(
    id uuid, symbol varchar, name varchar, created_at timestamptz
  );

  insert into security_prices (id, organization_id, security_id, price_date, price, source)
  select id, v_org_id, security_id, price_date, price, source
  from jsonb_to_recordset(coalesce(p_snapshot->'security_prices', '[]'::jsonb)) as x(
    id uuid, security_id uuid, price_date date, price numeric, source text
  );

  insert into investment_trades (id, organization_id, account_id, security_id, trade_date, kind, quantity, price, fees, journal_entry_id, created_at)
  select id, v_org_id, account_id, security_id, trade_date, kind, quantity, price, coalesce(fees, 0), journal_entry_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'investment_trades', '[]'::jsonb)) as x(
    id uuid, account_id uuid, security_id uuid, trade_date date, kind varchar, quantity numeric, price numeric,
    fees numeric, journal_entry_id uuid, created_at timestamptz
  );

  insert into recurring_invoices (id, organization_id, customer_id, frequency, next_date, tax_rate, is_active, created_at)
  select id, v_org_id, customer_id, frequency, next_date, tax_rate, is_active, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'recurring_invoices', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, customer_id uuid, frequency recurrence_frequency, next_date date,
    tax_rate numeric, is_active boolean, created_at timestamptz
  );

  insert into recurring_invoice_lines (id, recurring_invoice_id, item_id, account_id, description, quantity, unit_price)
  select x.id, (ri.entry->>'id')::uuid, x.item_id, x.account_id, x.description, x.quantity, x.unit_price
  from jsonb_array_elements(coalesce(p_snapshot->'recurring_invoices', '[]'::jsonb)) as ri(entry),
       jsonb_to_recordset(coalesce(ri.entry->'recurring_invoice_lines', '[]'::jsonb)) as x(
         id uuid, recurring_invoice_id uuid, item_id uuid, account_id uuid,
         description text, quantity numeric, unit_price numeric
       );

  insert into recurring_bills (id, organization_id, vendor_id, frequency, next_date, is_active, created_at)
  select id, v_org_id, vendor_id, frequency, next_date, is_active, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'recurring_bills', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, vendor_id uuid, frequency recurrence_frequency, next_date date,
    is_active boolean, created_at timestamptz
  );

  insert into recurring_bill_lines (id, recurring_bill_id, account_id, description, quantity, unit_price)
  select x.id, (rb.entry->>'id')::uuid, x.account_id, x.description, x.quantity, x.unit_price
  from jsonb_array_elements(coalesce(p_snapshot->'recurring_bills', '[]'::jsonb)) as rb(entry),
       jsonb_to_recordset(coalesce(rb.entry->'recurring_bill_lines', '[]'::jsonb)) as x(
         id uuid, recurring_bill_id uuid, account_id uuid, description text, quantity numeric, unit_price numeric
       );

  insert into tags (id, organization_id, name, color, created_at)
  select id, v_org_id, name, color, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'tags', '[]'::jsonb)) as x(
    id uuid, name varchar, color varchar, created_at timestamptz
  );

  insert into journal_entry_tags (id, organization_id, journal_entry_id, tag_id)
  select coalesce(id, gen_random_uuid()), v_org_id, journal_entry_id, tag_id
  from jsonb_to_recordset(coalesce(p_snapshot->'journal_entry_tags', '[]'::jsonb)) as x(
    id uuid, journal_entry_id uuid, tag_id uuid
  );

  insert into rule_groups (id, organization_id, name, priority, is_active, stop_processing, created_at)
  select id, v_org_id, name, coalesce(priority, 10), coalesce(is_active, true), coalesce(stop_processing, false), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'rule_groups', '[]'::jsonb)) as x(
    id uuid, name varchar, priority int, is_active boolean, stop_processing boolean, created_at timestamptz
  );

  insert into rules (id, organization_id, group_id, name, priority, is_active, strict, stop_processing, created_at)
  select id, v_org_id, group_id, name, coalesce(priority, 10), coalesce(is_active, true), coalesce(strict, true), coalesce(stop_processing, false), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'rules', '[]'::jsonb)) as x(
    id uuid, group_id uuid, name varchar, priority int, is_active boolean, strict boolean, stop_processing boolean, created_at timestamptz
  );

  insert into rule_triggers (id, organization_id, rule_id, position, field, operator, value, negate)
  select x.id, v_org_id, (r.entry->>'id')::uuid, coalesce(x.position, 0), x.field, x.operator, x.value, coalesce(x.negate, false)
  from jsonb_array_elements(coalesce(p_snapshot->'rules', '[]'::jsonb)) as r(entry),
       jsonb_to_recordset(coalesce(r.entry->'rule_triggers', '[]'::jsonb)) as x(
         id uuid, position int, field varchar, operator varchar, value varchar, negate boolean
       );

  insert into rule_actions (id, organization_id, rule_id, position, action_type, payload)
  select x.id, v_org_id, (r.entry->>'id')::uuid, coalesce(x.position, 0), x.action_type, coalesce(x.payload, '{}'::jsonb)
  from jsonb_array_elements(coalesce(p_snapshot->'rules', '[]'::jsonb)) as r(entry),
       jsonb_to_recordset(coalesce(r.entry->'rule_actions', '[]'::jsonb)) as x(
         id uuid, position int, action_type varchar, payload jsonb
       );

  -- A backup from before 20260101000102 has its rules in the old shape.
  perform import_categorization_rules(v_org_id, p_snapshot->'categorization_rules');

  insert into piggy_banks (id, organization_id, account_id, name, target_amount, target_date, notes, is_active, created_at)
  select id, v_org_id, account_id, name, target_amount, target_date, notes, coalesce(is_active, true), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'piggy_banks', '[]'::jsonb)) as x(
    id uuid, account_id uuid, name varchar, target_amount numeric, target_date date, notes text, is_active boolean, created_at timestamptz
  );

  insert into piggy_bank_events (id, organization_id, piggy_bank_id, amount, event_date, journal_entry_id, notes, created_at)
  select x.id, v_org_id, (pb.entry->>'id')::uuid, x.amount, x.event_date, x.journal_entry_id, x.notes, coalesce(x.created_at, now())
  from jsonb_array_elements(coalesce(p_snapshot->'piggy_banks', '[]'::jsonb)) as pb(entry),
       jsonb_to_recordset(coalesce(pb.entry->'piggy_bank_events', '[]'::jsonb)) as x(
         id uuid, amount numeric, event_date date, journal_entry_id uuid, notes text, created_at timestamptz
       );

  insert into recurring_journal_entries (id, organization_id, name, memo, frequency, next_date, end_date, anchor_day, auto_post, is_active, created_at)
  select id, v_org_id, name, memo, frequency, next_date, end_date, coalesce(anchor_day, extract(day from next_date)::smallint),
         coalesce(auto_post, true), coalesce(is_active, true), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'recurring_journal_entries', '[]'::jsonb)) as x(
    id uuid, name varchar, memo text, frequency varchar, next_date date, end_date date, anchor_day smallint,
    auto_post boolean, is_active boolean, created_at timestamptz
  );

  insert into recurring_journal_entry_lines (id, organization_id, recurring_journal_entry_id, account_id, description, debit, credit, class_id)
  select x.id, v_org_id, (r.entry->>'id')::uuid, x.account_id, x.description, coalesce(x.debit, 0), coalesce(x.credit, 0), x.class_id
  from jsonb_array_elements(coalesce(p_snapshot->'recurring_journal_entries', '[]'::jsonb)) as r(entry),
       jsonb_to_recordset(coalesce(r.entry->'recurring_journal_entry_lines', '[]'::jsonb)) as x(
         id uuid, account_id uuid, description text, debit numeric, credit numeric, class_id uuid
       );

  insert into expected_bills (id, organization_id, name, match_text, min_amount, max_amount, frequency, anchor_date, account_id, is_active, created_at)
  select id, v_org_id, name, match_text, min_amount, max_amount, frequency, anchor_date, account_id, coalesce(is_active, true), coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'expected_bills', '[]'::jsonb)) as x(
    id uuid, name varchar, match_text varchar, min_amount numeric, max_amount numeric, frequency varchar,
    anchor_date date, account_id uuid, is_active boolean, created_at timestamptz
  );

  insert into properties (id, organization_id, name, kind, address_street, address_city, address_state, address_zip, purchase_price, purchase_date, estimated_value, last_valuation_at, created_at)
  select id, v_org_id, name, coalesce(kind, 'real_estate'), address_street, address_city, address_state, address_zip, purchase_price, purchase_date, estimated_value, last_valuation_at, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'properties', '[]'::jsonb)) as x(
    id uuid, name text, kind text, address_street text, address_city text, address_state text, address_zip text,
    purchase_price numeric, purchase_date date, estimated_value numeric, last_valuation_at timestamptz, created_at timestamptz
  );

  insert into monthly_budgets (id, organization_id, account_id, year_month, budgeted_amount, notes, created_at, updated_at)
  select id, v_org_id, account_id, year_month, budgeted_amount, notes, coalesce(created_at, now()), coalesce(updated_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'monthly_budgets', '[]'::jsonb)) as x(
    id uuid, account_id uuid, year_month text, budgeted_amount numeric, notes text,
    created_at timestamptz, updated_at timestamptz
  );

  insert into net_worth_snapshots (id, organization_id, date, total_assets, total_liabilities, net_worth, breakdown, created_at)
  select id, v_org_id, date, total_assets, total_liabilities, net_worth, breakdown, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'net_worth_snapshots', '[]'::jsonb)) as x(
    id uuid, date date, total_assets numeric, total_liabilities numeric, net_worth numeric,
    breakdown jsonb, created_at timestamptz
  );

  insert into organization_timezone_changes (id, organization_id, changed_at, changed_by, old_timezone, new_timezone, first_affected, last_affected)
  select id, v_org_id, changed_at, null, old_timezone, new_timezone, first_affected, last_affected
  from jsonb_to_recordset(coalesce(p_snapshot->'timezone_changes', '[]'::jsonb)) as x(
    id uuid, changed_at timestamptz, old_timezone text, new_timezone text, first_affected date, last_affected date
  );

  insert into mortgage_notes (id, organization_id, name, borrower_name, borrower_address, lender_name, lender_address, property_address, origination_date, original_principal, annual_rate, term_months, first_payment_date, payment_amount, escrow_amount, match_text, note_account_id, interest_account_id, escrow_account_id, created_at)
  select id, v_org_id, name, borrower_name, borrower_address, lender_name, lender_address, property_address, origination_date, original_principal, annual_rate, term_months, first_payment_date, payment_amount, coalesce(escrow_amount, 0), match_text, note_account_id, interest_account_id, escrow_account_id, coalesce(created_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'mortgage_notes', '[]'::jsonb)) as x(
    id uuid, name text, borrower_name text, borrower_address text, lender_name text, lender_address text,
    property_address text, origination_date date, original_principal numeric, annual_rate numeric, term_months int,
    first_payment_date date, payment_amount numeric, escrow_amount numeric, match_text text,
    note_account_id uuid, interest_account_id uuid, escrow_account_id uuid, created_at timestamptz
  );

  -- Accounts went in before properties: now their properties.
  update accounts a set property_id = x.property_id
  from jsonb_to_recordset(coalesce(p_snapshot->'accounts', '[]'::jsonb)) as x(id uuid, property_id uuid)
  where a.id = x.id and a.organization_id = v_org_id and x.property_id is not null;

  insert into plugin_data (id, organization_id, plugin_id, key, value, updated_at)
  select id, v_org_id, plugin_id, key, value, coalesce(updated_at, now())
  from jsonb_to_recordset(coalesce(p_snapshot->'plugin_data', '[]'::jsonb)) as x(
    id uuid, plugin_id text, key text, value jsonb, updated_at timestamptz
  );

  -- Last: the period lock would refuse the entries above.
  update organizations set period_lock_date = (p_snapshot->'organization'->>'period_lock_date')::date
  where id = v_org_id;

  return v_org_id;
end;
$$;
