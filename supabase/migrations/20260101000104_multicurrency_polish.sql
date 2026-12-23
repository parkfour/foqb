-- ============================================================================
-- Currencies, the rest of it:
--
-- A line on an account in the book's own currency can say what it was in
-- another currency (a €42.00 dinner paid from a dollar card at 1.08):
-- journal_lines.foreign_currency with foreign_amount and exchange_rate, for
-- the record only. Debit and credit stay in the book's currency. On an
-- account kept in another currency, foreign_currency is that currency (or
-- left empty).
--
-- exchange_rates: one rate per currency pair and day, kept as they're
-- looked up (the Exchange Rates plugin's ECB rates), shared by every book.
--
-- Invoices and bills in another currency: currency and exchange_rate (book
-- currency per unit) on the document; its lines and totals stay in the
-- book's currency at that rate, so AR, AP and reports are unchanged. A
-- payment in that currency (record_foreign_invoice_payment /
-- record_foreign_bill_payment) relieves AR or AP at the document's rate and
-- books the difference from what came in or went out at the payment's rate
-- as a realized exchange gain or loss.
-- ============================================================================

alter table journal_lines
  add column foreign_currency varchar(3) check (foreign_currency is null or foreign_currency ~ '^[A-Z]{3}$');

create or replace function check_line_currency()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_currency varchar;
  v_book varchar;
begin
  select a.currency, o.currency into v_currency, v_book
    from accounts a join organizations o on o.id = a.organization_id
   where a.id = new.account_id;
  if v_currency is not null and v_currency <> v_book then
    if new.foreign_amount is null then
      raise exception 'A line on a % account needs its amount in %', v_currency, v_currency;
    end if;
    if new.foreign_currency is not null and new.foreign_currency <> v_currency then
      raise exception 'A line on a % account is in %, not %', v_currency, v_currency, new.foreign_currency;
    end if;
  elsif new.foreign_currency is not null then
    if new.foreign_currency = v_book then
      raise exception 'The book is already in %', v_book;
    end if;
    if new.foreign_amount is null or new.foreign_amount = 0 then
      raise exception 'Give the amount in %', new.foreign_currency;
    end if;
  elsif new.foreign_amount is not null then
    raise exception 'Only a line on an account in another currency, or one that says which currency it was in, has a foreign amount';
  end if;
  return new;
end;
$$;

drop trigger trg_journal_lines_currency on journal_lines;
create trigger trg_journal_lines_currency
  before insert or update of account_id, foreign_amount, foreign_currency on journal_lines for each row
  execute function check_line_currency();

-- ----------------------------------------------------------------------------
-- post_journal_entry as of 20260101000100, passing a line's foreign
-- currency through.
-- ----------------------------------------------------------------------------

create or replace function post_journal_entry(
  p_org_id uuid,
  p_entry_date date,
  p_memo text,
  p_lines jsonb,
  p_bank_transaction_id uuid default null
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_entry_id uuid;
  v_currency varchar;
  v_rate numeric;
begin
  -- The bank transaction's account currency, when it isn't the book's.
  if p_bank_transaction_id is not null
     and not exists (select 1 from jsonb_array_elements(p_lines) l where l->>'foreign_amount' is not null) then
    select a.currency, bt.exchange_rate into v_currency, v_rate
      from bank_transactions bt
      join accounts a on a.id = bt.account_id
      join organizations o on o.id = bt.organization_id
     where bt.id = p_bank_transaction_id and bt.organization_id = p_org_id
       and a.currency is not null and a.currency <> o.currency;
    if v_currency is not null and v_rate is null then
      raise exception 'Give this % transaction an exchange rate before booking it', v_currency;
    end if;
  end if;

  insert into journal_entries (organization_id, entry_date, memo, status, created_by)
  values (p_org_id, p_entry_date, p_memo, 'draft', auth.uid())
  returning id into v_entry_id;

  if v_currency is null then
    insert into journal_lines (journal_entry_id, account_id, description, debit, credit, class_id, foreign_amount, exchange_rate, foreign_currency)
    select v_entry_id, x.account_id, x.description, coalesce(x.debit, 0), coalesce(x.credit, 0), x.class_id, x.foreign_amount, x.exchange_rate,
           nullif(upper(trim(x.foreign_currency)), '')
      from jsonb_to_recordset(p_lines) as x(
        account_id uuid, description text, debit numeric, credit numeric, class_id uuid, foreign_amount numeric, exchange_rate numeric,
        foreign_currency text
      );
  else
    -- Each side's lines are rounded as running totals, so each side adds up
    -- to its whole amount rounded once and the entry balances. A category
    -- line worth under half a cent comes to nothing and is left out.
    -- A line in the account's currency that comes to nothing (the whole
    -- transaction is worth less than a cent in the book's currency) is
    -- refused by journal_lines' check.
    begin
      with x as (
        select e.ord, (e.val->>'account_id')::uuid as account_id, e.val->>'description' as description,
               (e.val->>'class_id')::uuid as class_id,
               coalesce((e.val->>'debit')::numeric, 0) as d, coalesce((e.val->>'credit')::numeric, 0) as c
          from jsonb_array_elements(p_lines) with ordinality as e(val, ord)
      ), y as (
        select x.*, a.currency = v_currency as in_currency,
               round(sum(d) over w * v_rate, 2) - round((sum(d) over w - d) * v_rate, 2) as bd,
               round(sum(c) over w * v_rate, 2) - round((sum(c) over w - c) * v_rate, 2) as bc
          from x join accounts a on a.id = x.account_id
        window w as (order by x.ord)
      )
      insert into journal_lines (journal_entry_id, account_id, description, debit, credit, class_id, foreign_amount, exchange_rate, foreign_currency)
      select v_entry_id, account_id, description, bd, bc, class_id,
             case when in_currency then d + c end,
             case when in_currency then v_rate end,
             case when in_currency then v_currency end
        from y
       where bd + bc > 0 or in_currency;
    exception when check_violation then
      raise exception 'This transaction is worth less than a cent in the book''s currency; ignore it instead';
    end;
  end if;

  update journal_entries set status = 'posted' where id = v_entry_id;

  if p_bank_transaction_id is not null then
    update bank_transactions
       set status = 'matched', journal_entry_id = v_entry_id
     where id = p_bank_transaction_id
       and organization_id = p_org_id
       and status = 'unreconciled';

    if not found then
      raise exception 'That bank transaction is not an available unreconciled transaction';
    end if;
  end if;

  return v_entry_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- Exchange rates, as looked up: shared, read by anyone signed in, written
-- by the server (service role) only.
-- ----------------------------------------------------------------------------

create table exchange_rates (
  base_currency   varchar(3) not null check (base_currency ~ '^[A-Z]{3}$'),
  quote_currency  varchar(3) not null check (quote_currency ~ '^[A-Z]{3}$'),
  rate_date       date not null,
  rate            numeric(18, 8) not null check (rate > 0),
  source          varchar(100) not null,
  fetched_at      timestamptz not null default now(),
  primary key (base_currency, quote_currency, rate_date),
  check (base_currency <> quote_currency)
);

alter table exchange_rates enable row level security;
create policy "Anyone signed in can read exchange rates" on exchange_rates for select to authenticated using (true);

-- ----------------------------------------------------------------------------
-- Invoices and bills in another currency
-- ----------------------------------------------------------------------------

alter table invoices
  add column currency varchar(3) check (currency is null or currency ~ '^[A-Z]{3}$'),
  add column exchange_rate numeric(18, 8) check (exchange_rate > 0),
  add constraint invoices_currency_rate check ((currency is null) = (exchange_rate is null));

alter table bills
  add column currency varchar(3) check (currency is null or currency ~ '^[A-Z]{3}$'),
  add column exchange_rate numeric(18, 8) check (exchange_rate > 0),
  add constraint bills_currency_rate check ((currency is null) = (exchange_rate is null));

alter table invoice_payments
  add column foreign_amount numeric(18, 4) check (foreign_amount > 0),
  add column exchange_rate numeric(18, 8) check (exchange_rate > 0);

alter table bill_payments
  add column foreign_amount numeric(18, 4) check (foreign_amount > 0),
  add column exchange_rate numeric(18, 8) check (exchange_rate > 0);

-- A document's currency is another one than the book's.
create or replace function check_document_currency()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.currency is not null and new.currency = (select currency from organizations where id = new.organization_id) then
    raise exception 'The book is already in %; leave the currency empty', new.currency;
  end if;
  return new;
end;
$$;

create trigger trg_invoices_currency before insert or update of currency on invoices
  for each row execute function check_document_currency();
create trigger trg_bills_currency before insert or update of currency on bills
  for each row execute function check_document_currency();

-- Shared by the two payments below. A payment of p_foreign_amount at
-- p_rate: what came in or went out (in the book's currency) is
-- p_foreign_amount × p_rate, or the bank transaction's amount; the control
-- account moves by the same foreign amount at the document's rate, or by
-- what's left when it settles the document; the difference is the gain or
-- loss. Returns (cash, control, foreign remaining before).
create or replace function foreign_payment_amounts(
  p_total numeric, p_paid numeric, p_doc_rate numeric, p_foreign_amount numeric, p_rate numeric, p_cash numeric
)
returns table (cash numeric, control numeric, settles boolean)
language plpgsql
immutable
as $$
declare
  v_remaining numeric := round(p_total - p_paid, 2);
  v_foreign_remaining numeric := round(v_remaining / p_doc_rate, 2);
begin
  if p_foreign_amount is null or p_foreign_amount <= 0 then
    raise exception 'Give the amount paid in the document''s currency';
  end if;
  if round(p_foreign_amount, 2) > v_foreign_remaining then
    raise exception 'That''s more than the % left to pay', to_char(v_foreign_remaining, 'FM999999999990.00');
  end if;
  settles := round(p_foreign_amount, 2) = v_foreign_remaining;
  control := case when settles then v_remaining else least(round(p_foreign_amount * p_doc_rate, 2), v_remaining) end;
  cash := coalesce(p_cash, round(p_foreign_amount * p_rate, 2));
  if cash <= 0 then
    raise exception 'The payment comes to nothing in the book''s currency';
  end if;
  return next;
end;
$$;

create or replace function record_foreign_invoice_payment(
  p_invoice_id uuid,
  p_payment_date date,
  p_foreign_amount numeric,
  p_exchange_rate numeric,
  p_deposit_account_id uuid,
  p_ar_account_id uuid,
  p_fx_account_id uuid,
  p_bank_transaction_id uuid default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_invoice invoices%rowtype;
  v_account uuid := p_deposit_account_id;
  v_bank bank_transactions%rowtype;
  v_cash numeric;
  v_total numeric;
  v_paid numeric;
  v_amt record;
  v_diff numeric;
  v_lines jsonb;
  v_entry_id uuid;
  v_payment_id uuid;
begin
  select * into v_invoice from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_invoice.currency is null then
    raise exception 'This invoice is in the book''s currency';
  end if;
  if v_invoice.status in ('paid', 'void') then
    raise exception 'Invoice is already %', v_invoice.status;
  end if;

  if p_bank_transaction_id is not null then
    select * into v_bank from bank_transactions
     where id = p_bank_transaction_id and organization_id = v_invoice.organization_id
     for update;
    if not found or v_bank.status <> 'unreconciled' or v_bank.amount <= 0 or v_bank.account_id is null then
      raise exception 'That bank transaction is not an available unreconciled deposit';
    end if;
    v_cash := v_bank.amount;
    v_account := v_bank.account_id;
  elsif p_exchange_rate is null or p_exchange_rate <= 0 then
    raise exception 'Give the exchange rate on the day it was paid';
  end if;
  -- ponytail: the deposit account is in the book's currency; a deposit to
  -- an account kept in the invoice's currency isn't handled yet.
  if exists (select 1 from accounts a join organizations o on o.id = a.organization_id
              where a.id = v_account and a.currency is not null and a.currency <> o.currency) then
    raise exception 'Deposit a foreign payment to an account in the book''s currency';
  end if;

  v_total := coalesce((select sum(amount) from invoice_lines where invoice_id = p_invoice_id), 0) + coalesce(v_invoice.tax_amount, 0);
  v_paid := coalesce((select sum(amount) from invoice_payments where invoice_id = p_invoice_id), 0);
  select * into v_amt from foreign_payment_amounts(v_total, v_paid, v_invoice.exchange_rate, p_foreign_amount, p_exchange_rate, v_cash);

  v_diff := v_amt.cash - v_amt.control;
  v_lines := jsonb_build_array(
    jsonb_build_object('account_id', v_account, 'debit', v_amt.cash, 'credit', 0,
                       'foreign_currency', v_invoice.currency, 'foreign_amount', p_foreign_amount,
                       'exchange_rate', round(v_amt.cash / p_foreign_amount, 8)),
    jsonb_build_object('account_id', p_ar_account_id, 'debit', 0, 'credit', v_amt.control)
  );
  if v_diff <> 0 then
    if p_fx_account_id is null then
      raise exception 'Choose the account for exchange gains and losses';
    end if;
    -- More came in than AR carried: a gain (credit); less: a loss (debit).
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account_id', p_fx_account_id, 'description', 'Realized exchange ' || case when v_diff > 0 then 'gain' else 'loss' end,
      'debit', greatest(-v_diff, 0), 'credit', greatest(v_diff, 0)));
  end if;

  v_entry_id := post_journal_entry(v_invoice.organization_id, p_payment_date,
    'Payment for invoice ' || v_invoice.invoice_number, v_lines, p_bank_transaction_id);

  insert into invoice_payments (organization_id, invoice_id, payment_date, amount, deposit_account_id, bank_transaction_id,
                                journal_entry_id, foreign_amount, exchange_rate)
  values (v_invoice.organization_id, p_invoice_id, p_payment_date, v_amt.control, v_account, p_bank_transaction_id,
          v_entry_id, p_foreign_amount, round(v_amt.cash / p_foreign_amount, 8))
  returning id into v_payment_id;

  update invoices set status = case when v_amt.settles then 'paid' else 'partial' end where id = p_invoice_id;
  return jsonb_build_object('id', v_payment_id, 'status', case when v_amt.settles then 'paid' else 'partial' end, 'gain', v_diff);
end;
$$;

create or replace function record_foreign_bill_payment(
  p_bill_id uuid,
  p_payment_date date,
  p_foreign_amount numeric,
  p_exchange_rate numeric,
  p_payment_account_id uuid,
  p_ap_account_id uuid,
  p_fx_account_id uuid,
  p_bank_transaction_id uuid default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_bill bills%rowtype;
  v_account uuid := p_payment_account_id;
  v_bank bank_transactions%rowtype;
  v_cash numeric;
  v_total numeric;
  v_paid numeric;
  v_amt record;
  v_diff numeric;
  v_lines jsonb;
  v_entry_id uuid;
  v_payment_id uuid;
begin
  select * into v_bill from bills where id = p_bill_id for update;
  if not found then
    raise exception 'Bill not found';
  end if;
  if v_bill.currency is null then
    raise exception 'This bill is in the book''s currency';
  end if;
  if v_bill.status in ('paid', 'void') then
    raise exception 'Bill is already %', v_bill.status;
  end if;

  if p_bank_transaction_id is not null then
    select * into v_bank from bank_transactions
     where id = p_bank_transaction_id and organization_id = v_bill.organization_id
     for update;
    if not found or v_bank.status <> 'unreconciled' or v_bank.amount >= 0 or v_bank.account_id is null then
      raise exception 'That bank transaction is not an available unreconciled payment';
    end if;
    v_cash := -v_bank.amount;
    v_account := v_bank.account_id;
  elsif p_exchange_rate is null or p_exchange_rate <= 0 then
    raise exception 'Give the exchange rate on the day it was paid';
  end if;
  if exists (select 1 from accounts a join organizations o on o.id = a.organization_id
              where a.id = v_account and a.currency is not null and a.currency <> o.currency) then
    raise exception 'Pay a foreign bill from an account in the book''s currency';
  end if;

  v_total := coalesce((select sum(amount) from bill_lines where bill_id = p_bill_id), 0);
  v_paid := coalesce((select sum(amount) from bill_payments where bill_id = p_bill_id), 0);
  select * into v_amt from foreign_payment_amounts(v_total, v_paid, v_bill.exchange_rate, p_foreign_amount, p_exchange_rate, v_cash);

  -- More went out than AP carried: a loss (debit); less: a gain (credit).
  v_diff := v_amt.cash - v_amt.control;
  v_lines := jsonb_build_array(
    jsonb_build_object('account_id', p_ap_account_id, 'debit', v_amt.control, 'credit', 0),
    jsonb_build_object('account_id', v_account, 'debit', 0, 'credit', v_amt.cash,
                       'foreign_currency', v_bill.currency, 'foreign_amount', p_foreign_amount,
                       'exchange_rate', round(v_amt.cash / p_foreign_amount, 8))
  );
  if v_diff <> 0 then
    if p_fx_account_id is null then
      raise exception 'Choose the account for exchange gains and losses';
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account_id', p_fx_account_id, 'description', 'Realized exchange ' || case when v_diff > 0 then 'loss' else 'gain' end,
      'debit', greatest(v_diff, 0), 'credit', greatest(-v_diff, 0)));
  end if;

  v_entry_id := post_journal_entry(v_bill.organization_id, p_payment_date,
    'Payment for bill ' || v_bill.bill_number, v_lines, p_bank_transaction_id);

  insert into bill_payments (organization_id, bill_id, payment_date, amount, payment_account_id, bank_transaction_id,
                             journal_entry_id, foreign_amount, exchange_rate)
  values (v_bill.organization_id, p_bill_id, p_payment_date, v_amt.control, v_account, p_bank_transaction_id,
          v_entry_id, p_foreign_amount, round(v_amt.cash / p_foreign_amount, 8))
  returning id into v_payment_id;

  update bills set status = case when v_amt.settles then 'paid' else 'partial' end where id = p_bill_id;
  return jsonb_build_object('id', v_payment_id, 'status', case when v_amt.settles then 'paid' else 'partial' end, 'loss', v_diff);
end;
$$;

revoke execute on function record_foreign_invoice_payment(uuid, date, numeric, numeric, uuid, uuid, uuid, uuid) from public, anon;
revoke execute on function record_foreign_bill_payment(uuid, date, numeric, numeric, uuid, uuid, uuid, uuid) from public, anon;

-- ----------------------------------------------------------------------------
-- restore_organization as of 20260101000103, with lines' foreign currency,
-- invoices' and bills' currency and rate, and foreign payments' amounts.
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

  insert into journal_lines (id, journal_entry_id, account_id, description, debit, credit, reconciliation_id, cleared, class_id, foreign_amount, exchange_rate, foreign_currency)
  select x.id, (je.entry->>'id')::uuid, x.account_id, x.description, x.debit, x.credit, x.reconciliation_id, coalesce(x.cleared, false), x.class_id, x.foreign_amount, x.exchange_rate, x.foreign_currency
  from jsonb_array_elements(coalesce(p_snapshot->'journal_entries', '[]'::jsonb)) as je(entry),
       jsonb_to_recordset(coalesce(je.entry->'journal_lines', '[]'::jsonb)) as x(
         id uuid, journal_entry_id uuid, account_id uuid, description text,
         debit numeric, credit numeric, reconciliation_id uuid, cleared boolean, class_id uuid,
         foreign_amount numeric, exchange_rate numeric, foreign_currency varchar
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

  insert into invoices (id, organization_id, customer_id, invoice_number, invoice_date, due_date, status, journal_entry_id, created_at, tax_rate, tax_amount, currency, exchange_rate)
  select id, v_org_id, customer_id, invoice_number, invoice_date, due_date, status, journal_entry_id, coalesce(created_at, now()), tax_rate, tax_amount, currency, exchange_rate
  from jsonb_to_recordset(coalesce(p_snapshot->'invoices', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, customer_id uuid, invoice_number varchar, invoice_date date, due_date date,
    status varchar, journal_entry_id uuid, created_at timestamptz, tax_rate numeric, tax_amount numeric,
    currency varchar, exchange_rate numeric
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

  insert into bills (id, organization_id, vendor_id, bill_number, bill_date, due_date, status, journal_entry_id, created_at, currency, exchange_rate)
  select id, v_org_id, vendor_id, bill_number, bill_date, due_date, status, journal_entry_id, coalesce(created_at, now()), currency, exchange_rate
  from jsonb_to_recordset(coalesce(p_snapshot->'bills', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, vendor_id uuid, bill_number varchar, bill_date date, due_date date,
    status varchar, journal_entry_id uuid, created_at timestamptz, currency varchar, exchange_rate numeric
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

  insert into invoice_payments (id, organization_id, invoice_id, payment_date, amount, deposit_account_id, journal_entry_id, created_at, bank_transaction_id, credit_memo_id, foreign_amount, exchange_rate)
  select id, v_org_id, invoice_id, payment_date, amount, deposit_account_id, journal_entry_id, coalesce(created_at, now()), bank_transaction_id, credit_memo_id, foreign_amount, exchange_rate
  from jsonb_to_recordset(coalesce(p_snapshot->'invoice_payments', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, invoice_id uuid, payment_date date, amount numeric,
    deposit_account_id uuid, journal_entry_id uuid, created_at timestamptz, bank_transaction_id uuid, credit_memo_id uuid,
    foreign_amount numeric, exchange_rate numeric
  );

  insert into bill_payments (id, organization_id, bill_id, payment_date, amount, payment_account_id, journal_entry_id, created_at, bank_transaction_id, foreign_amount, exchange_rate)
  select id, v_org_id, bill_id, payment_date, amount, payment_account_id, journal_entry_id, coalesce(created_at, now()), bank_transaction_id, foreign_amount, exchange_rate
  from jsonb_to_recordset(coalesce(p_snapshot->'bill_payments', '[]'::jsonb)) as x(
    id uuid, organization_id uuid, bill_id uuid, payment_date date, amount numeric,
    payment_account_id uuid, journal_entry_id uuid, created_at timestamptz, bank_transaction_id uuid,
    foreign_amount numeric, exchange_rate numeric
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
