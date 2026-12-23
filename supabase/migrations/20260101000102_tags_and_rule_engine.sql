-- ============================================================================
-- Tags, and a rule engine with groups, several conditions and several
-- actions per rule.
--
-- Tags: a book's own labels ("Vacation 2026", "Reimbursable", "Kitchen
-- remodel"), any number on a journal entry, unlike a class (one per line,
-- migration 089). Reports can be narrowed to one tag.
--
-- Rules: categorization_rules (one condition set, one category, first
-- match wins) becomes rule_groups > rules > rule_triggers + rule_actions,
-- evaluated in lib/rules/engine.ts. Each old rule is carried over with the
-- same id as one rule in a "Categorization rules" group, with its
-- conditions as triggers (all must match), its category as a set_category
-- action, and stop_processing on, so it still wins when it matches first.
-- Its priority is renumbered (10, 20, 30, ...) in the old evaluation
-- order, which also put a rule for one bank account before a rule for any
-- account at the same priority.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Tags
-- ----------------------------------------------------------------------------

create table tags (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  name             varchar(50) not null check (length(trim(name)) > 0),
  color            varchar(7) check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at       timestamptz not null default now()
);
create unique index tags_org_lower_name on tags (organization_id, lower(name));

create table journal_entry_tags (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations (id) on delete cascade,
  journal_entry_id  uuid not null references journal_entries (id) on delete cascade,
  tag_id            uuid not null references tags (id) on delete cascade,
  unique (journal_entry_id, tag_id)
);
create index idx_journal_entry_tags_tag on journal_entry_tags (tag_id);
create index idx_journal_entry_tags_org on journal_entry_tags (organization_id);

create trigger trg_same_org before insert or update of organization_id, journal_entry_id, tag_id
  on journal_entry_tags for each row
  execute function enforce_same_org('self', 'journal_entry_id', 'journal_entries', 'tag_id', 'tags');

-- ----------------------------------------------------------------------------
-- Rule groups, rules, triggers, actions
-- ----------------------------------------------------------------------------

create table rule_groups (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  name             varchar(100) not null check (length(trim(name)) > 0),
  priority         integer not null default 10,
  is_active        boolean not null default true,
  -- A rule in this group that matched ends the run: later groups are skipped.
  stop_processing  boolean not null default false,
  created_at       timestamptz not null default now()
);

create table rules (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  group_id         uuid not null references rule_groups (id) on delete cascade,
  name             varchar(100) not null check (length(trim(name)) > 0),
  priority         integer not null default 10,
  is_active        boolean not null default true,
  -- true: every trigger must match; false: any one.
  strict           boolean not null default true,
  -- Matched: later rules in the group are skipped.
  stop_processing  boolean not null default false,
  created_at       timestamptz not null default now()
);
create index idx_rules_group on rules (group_id, priority);
create index idx_rules_org on rules (organization_id);

create trigger trg_same_org before insert or update of organization_id, group_id
  on rules for each row
  execute function enforce_same_org('self', 'group_id', 'rule_groups');

create table rule_triggers (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  rule_id          uuid not null references rules (id) on delete cascade,
  position         integer not null default 0,
  field            varchar(20) not null check (field in (
                     'description', 'amount', 'bank_account_id', 'transaction_type', 'date',
                     'day_of_month', 'currency', 'memo', 'has_tag')),
  operator         varchar(20) not null check (operator in (
                     'contains', 'starts_with', 'ends_with', 'exact', 'regex',
                     'eq', 'gt', 'gte', 'lt', 'lte', 'in')),
  value            varchar(500) not null,
  negate           boolean not null default false,
  -- Which operators each field takes (lib/rules/types.ts has the same table).
  check (case field
    when 'description' then operator in ('contains', 'starts_with', 'ends_with', 'exact', 'regex', 'in')
    when 'memo' then operator in ('contains', 'starts_with', 'ends_with', 'exact', 'regex', 'in')
    when 'amount' then operator in ('eq', 'gt', 'gte', 'lt', 'lte')
    when 'date' then operator in ('eq', 'gt', 'gte', 'lt', 'lte')
    when 'day_of_month' then operator in ('eq', 'gt', 'gte', 'lt', 'lte', 'in')
    when 'bank_account_id' then operator in ('eq', 'in')
    when 'currency' then operator in ('eq', 'in')
    when 'transaction_type' then operator = 'eq' and value in ('debit', 'credit')
    when 'has_tag' then operator = 'eq'
  end)
);
create index idx_rule_triggers_rule on rule_triggers (rule_id, position);

create trigger trg_same_org before insert or update of organization_id, rule_id
  on rule_triggers for each row
  execute function enforce_same_org('self', 'rule_id', 'rules');

create table rule_actions (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id) on delete cascade,
  rule_id          uuid not null references rules (id) on delete cascade,
  position         integer not null default 0,
  action_type      varchar(30) not null check (action_type in (
                     'set_category', 'set_class', 'set_memo', 'append_memo', 'add_tag', 'remove_tag',
                     'split_percent', 'split_fixed', 'ignore', 'convert_to_transfer')),
  payload          jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object')
);
create index idx_rule_actions_rule on rule_actions (rule_id, position);

create trigger trg_same_org before insert or update of organization_id, rule_id
  on rule_actions for each row
  execute function enforce_same_org('self', 'rule_id', 'rules');

-- A trigger's value and an action's payload name accounts, classes and
-- tags by id, in text: none of them may be another book's. An id that's
-- no longer there (an account deleted since) is let through, so a backup
-- still restores; the engine skips what it can't find.
create or replace function enforce_rule_refs_same_org()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Each reference as { "t": table, "id": id }.
  v_refs jsonb := '[]'::jsonb;
  v_bad text;
begin
  if tg_table_name = 'rule_triggers' then
    if new.field = 'bank_account_id' then
      select coalesce(jsonb_agg(jsonb_build_object('t', 'accounts', 'id', trim(v))), '[]'::jsonb)
        into v_refs from unnest(string_to_array(new.value, ',')) v where trim(v) <> '';
    elsif new.field = 'has_tag' then
      v_refs := jsonb_build_array(jsonb_build_object('t', 'tags', 'id', new.value));
    end if;
  else
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_refs
      from (
        select jsonb_build_object('t', 'accounts', 'id', new.payload->>'account_id') as r where new.payload ? 'account_id'
        union all
        select jsonb_build_object('t', 'accounts', 'id', new.payload->>'remainder_account_id') where new.payload ? 'remainder_account_id'
        union all
        select jsonb_build_object('t', 'classes', 'id', new.payload->>'class_id') where new.payload->>'class_id' is not null
        union all
        select jsonb_build_object('t', 'tags', 'id', new.payload->>'tag_id') where new.payload ? 'tag_id'
        union all
        select jsonb_build_object('t', 'accounts', 'id', s->>'account_id')
          from jsonb_array_elements(case when jsonb_typeof(new.payload->'splits') = 'array' then new.payload->'splits' else '[]'::jsonb end) s
         where s ? 'account_id'
        union all
        select jsonb_build_object('t', 'classes', 'id', s->>'class_id')
          from jsonb_array_elements(case when jsonb_typeof(new.payload->'splits') = 'array' then new.payload->'splits' else '[]'::jsonb end) s
         where s->>'class_id' is not null
      ) refs;
  end if;

  select r->>'t' into v_bad
    from jsonb_array_elements(v_refs) r
   where (r->>'t' = 'accounts' and exists (select 1 from accounts where id = (r->>'id')::uuid and organization_id <> new.organization_id))
      or (r->>'t' = 'classes' and exists (select 1 from classes where id = (r->>'id')::uuid and organization_id <> new.organization_id))
      or (r->>'t' = 'tags' and exists (select 1 from tags where id = (r->>'id')::uuid and organization_id <> new.organization_id))
   limit 1;
  if v_bad is not null then
    raise exception '%: % must be one of this book''s own', tg_table_name, v_bad;
  end if;
  return new;
end;
$$;

create trigger trg_rule_refs_same_org before insert or update on rule_triggers
  for each row execute function enforce_rule_refs_same_org();
create trigger trg_rule_refs_same_org before insert or update on rule_actions
  for each row execute function enforce_rule_refs_same_org();

-- An active rule's regex triggers must compile in Postgres's regex engine,
-- the one that runs them (rule_regex_matches below), as in migration 049.
create or replace function validate_rule_trigger_pattern()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.operator = 'regex' and exists (select 1 from rules where id = new.rule_id and is_active) then
    begin
      perform '' ~* new.value;
    exception when invalid_regular_expression then
      raise exception 'The pattern "%" isn''t a valid regular expression', new.value;
    end;
  end if;
  return new;
end;
$$;

create trigger trg_validate_rule_trigger_pattern before insert or update on rule_triggers
  for each row execute function validate_rule_trigger_pattern();

-- Switching a rule on checks its patterns again.
create or replace function validate_rule_patterns_on_activate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_pattern text;
begin
  if new.is_active and not old.is_active then
    for v_pattern in select value from rule_triggers where rule_id = new.id and operator = 'regex' loop
      begin
        perform '' ~* v_pattern;
      exception when invalid_regular_expression then
        raise exception 'The pattern "%" isn''t a valid regular expression', v_pattern;
      end;
    end loop;
  end if;
  return new;
end;
$$;

create trigger trg_validate_rule_patterns_on_activate before update of is_active on rules
  for each row execute function validate_rule_patterns_on_activate();

-- Which texts each pattern matches (case-insensitive), for the engine's
-- regex triggers: run by Postgres, whose regex engine doesn't backtrack
-- without end the way JavaScript's can on a hostile pattern, under the
-- statement timeout. A pattern that doesn't compile matches nothing.
create or replace function rule_regex_matches(p_patterns text[], p_texts text[])
returns table (pattern_index int, text_index int)
language plpgsql
stable
set search_path = public
as $$
declare
  i int;
begin
  for i in 1 .. coalesce(array_length(p_patterns, 1), 0) loop
    begin
      return query
        select i, t.ord::int
          from unnest(p_texts) with ordinality as t(txt, ord)
         where t.txt ~* p_patterns[i];
    exception when invalid_regular_expression then
      null;
    end;
  end loop;
end;
$$;

revoke execute on function rule_regex_matches(text[], text[]) from public, anon;
grant execute on function rule_regex_matches(text[], text[]) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Row-level security: members read, owners and accountants write.
-- ----------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['tags', 'journal_entry_tags', 'rule_groups', 'rules', 'rule_triggers', 'rule_actions'] loop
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
-- Carrying old rules over (the migration below, and restoring a backup
-- made before this one).
-- ----------------------------------------------------------------------------

create or replace function import_categorization_rules(p_org_id uuid, p_rules jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_group uuid;
  v_rule uuid;
  r record;
  n int := 0;
begin
  if p_rules is null or jsonb_typeof(p_rules) <> 'array' or jsonb_array_length(p_rules) = 0 then
    return;
  end if;

  insert into rule_groups (organization_id, name, priority)
  values (p_org_id, 'Categorization rules', 10)
  returning id into v_group;

  for r in
    select * from jsonb_to_recordset(p_rules) as x(
      id uuid, target_account_id uuid, bank_account_id uuid, rule_name varchar, match_type varchar,
      match_text varchar, transaction_type varchar, min_amount numeric, max_amount numeric,
      priority int, is_active boolean, created_at timestamptz
    )
    order by coalesce(x.priority, 10), (x.bank_account_id is null), x.created_at, x.id
  loop
    n := n + 1;
    insert into rules (id, organization_id, group_id, name, priority, is_active, strict, stop_processing, created_at)
    values (coalesce(r.id, gen_random_uuid()), p_org_id, v_group, coalesce(nullif(trim(r.rule_name), ''), 'Rule ' || n),
            n * 10, coalesce(r.is_active, true), true, true, coalesce(r.created_at, now()))
    returning id into v_rule;

    insert into rule_triggers (organization_id, rule_id, position, field, operator, value)
    select p_org_id, v_rule, t.position, t.field, t.operator, t.value
      from (values
        (0, 'description', coalesce(r.match_type, 'contains'), r.match_text),
        (1, 'bank_account_id', 'eq', r.bank_account_id::text),
        (2, 'transaction_type', 'eq', nullif(r.transaction_type, 'any')),
        (3, 'amount', 'gte', r.min_amount::text),
        (4, 'amount', 'lte', r.max_amount::text)
      ) as t(position, field, operator, value)
     where t.value is not null;

    insert into rule_actions (organization_id, rule_id, position, action_type, payload)
    values (p_org_id, v_rule, 0, 'set_category', jsonb_build_object('account_id', r.target_account_id));
  end loop;
end;
$$;

revoke execute on function import_categorization_rules(uuid, jsonb) from public, anon, authenticated;

do $$
declare
  o record;
begin
  for o in select distinct organization_id from categorization_rules loop
    perform import_categorization_rules(
      o.organization_id,
      (select jsonb_agg(to_jsonb(c)) from categorization_rules c where c.organization_id = o.organization_id)
    );
  end loop;
end;
$$;

drop function match_bank_transaction(uuid, text, numeric, uuid);
drop table categorization_rules;
drop function validate_rule_pattern();

-- ----------------------------------------------------------------------------
-- Re-booking a categorized bank transaction (a rule applied to the past):
-- the entry is voided and a new one posted with the bank line as it was
-- (reconciliation, cleared, foreign amount) and the category lines given,
-- each { account_id, amount, class_id, description }, adding up to the
-- bank line. Refused where recategorize_bank_transaction is (a payment, a
-- transfer, a locked period), except that a split may be re-booked; and
-- on an account in another currency, whose lines are converted at booking.
-- ----------------------------------------------------------------------------

create or replace function rebook_bank_transaction(p_bank_transaction_id uuid, p_lines jsonb, p_memo text default null)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_bt bank_transactions%rowtype;
  v_entry journal_entries%rowtype;
  v_bank journal_lines%rowtype;
  v_total numeric;
  v_new uuid;
begin
  select * into v_bt from bank_transactions where id = p_bank_transaction_id for update;
  if not found or not is_org_writer(v_bt.organization_id) then
    raise exception 'You can''t change this transaction';
  end if;
  if v_bt.journal_entry_id is null or v_bt.status <> 'matched' then
    raise exception 'Only a categorized transaction can be re-booked';
  end if;
  if exists (select 1 from invoice_payments p where p.journal_entry_id = v_bt.journal_entry_id or p.bank_transaction_id = v_bt.id)
     or exists (select 1 from bill_payments p where p.journal_entry_id = v_bt.journal_entry_id or p.bank_transaction_id = v_bt.id) then
    raise exception 'Matched to a payment — change the payment instead';
  end if;
  if exists (select 1 from bank_transactions o where o.journal_entry_id = v_bt.journal_entry_id and o.id <> v_bt.id) then
    raise exception 'A transfer between two of your accounts — re-open it to change it';
  end if;

  select * into v_entry from journal_entries where id = v_bt.journal_entry_id;
  if exists (
    select 1 from organizations o
     where o.id = v_bt.organization_id and o.period_lock_date is not null and v_entry.entry_date <= o.period_lock_date
  ) then
    raise exception 'In a locked period';
  end if;
  if exists (
    select 1 from accounts a join organizations o on o.id = a.organization_id
     where a.id = v_bt.account_id and a.currency is not null and a.currency <> o.currency
  ) then
    raise exception 'An account in another currency — re-book it from Journal Entries';
  end if;

  select * into v_bank from journal_lines where journal_entry_id = v_entry.id and account_id = v_bt.account_id limit 1;
  if not found then
    raise exception 'This transaction''s entry has no line on its bank account';
  end if;

  select coalesce(sum((l->>'amount')::numeric), 0) into v_total from jsonb_array_elements(p_lines) l;
  if jsonb_array_length(p_lines) = 0
     or exists (select 1 from jsonb_array_elements(p_lines) l where coalesce((l->>'amount')::numeric, 0) <= 0)
     or v_total <> v_bank.debit + v_bank.credit then
    raise exception 'The new lines must add up to the transaction''s amount';
  end if;

  insert into journal_entries (organization_id, entry_date, memo, status, created_by)
  values (v_entry.organization_id, v_entry.entry_date, coalesce(p_memo, v_entry.memo), 'draft', auth.uid())
  returning id into v_new;

  insert into journal_lines (journal_entry_id, account_id, description, debit, credit, reconciliation_id, cleared, class_id, foreign_amount, exchange_rate)
  values (v_new, v_bank.account_id, v_bank.description, v_bank.debit, v_bank.credit, v_bank.reconciliation_id,
          v_bank.cleared, v_bank.class_id, v_bank.foreign_amount, v_bank.exchange_rate);

  -- The category side is the opposite of the bank line's.
  insert into journal_lines (journal_entry_id, account_id, description, debit, credit, class_id)
  select v_new, x.account_id, coalesce(x.description, coalesce(p_memo, v_entry.memo)),
         case when v_bank.credit > 0 then x.amount else 0 end,
         case when v_bank.debit > 0 then x.amount else 0 end,
         x.class_id
    from jsonb_to_recordset(p_lines) as x(account_id uuid, amount numeric, class_id uuid, description text);

  update journal_entries set status = 'posted' where id = v_new;

  update journal_lines set reconciliation_id = null where journal_entry_id = v_entry.id;
  update journal_entries set status = 'void' where id = v_entry.id;
  update bank_transactions set journal_entry_id = v_new where id = v_bt.id;
  return v_new;
end;
$$;

revoke execute on function rebook_bank_transaction(uuid, jsonb, text) from public, anon;

-- A bank transaction re-booked onto a new entry (re-categorized, re-booked,
-- a bank change applied) keeps its entry's tags.
create or replace function carry_entry_tags()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into journal_entry_tags (organization_id, journal_entry_id, tag_id)
  select t.organization_id, new.journal_entry_id, t.tag_id
    from journal_entry_tags t
   where t.journal_entry_id = old.journal_entry_id
  on conflict (journal_entry_id, tag_id) do nothing;
  return new;
end;
$$;

create trigger trg_carry_entry_tags after update of journal_entry_id on bank_transactions
  for each row
  when (old.journal_entry_id is not null and new.journal_entry_id is not null
        and old.journal_entry_id is distinct from new.journal_entry_id)
  execute function carry_entry_tags();

-- ----------------------------------------------------------------------------
-- Profit and loss for the entries with one tag. Guarded like
-- get_income_statement.
-- ----------------------------------------------------------------------------

create or replace function get_income_statement_for_tag(p_org_id uuid, p_start_date date, p_end_date date, p_tag_id uuid)
returns table (
  account_id      uuid,
  account_number  varchar,
  name            varchar,
  type            account_type,
  amount          numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if auth.uid() is not null and (p_org_id is null or p_org_id not in (select get_user_org_ids())) then
    raise exception 'Not one of your books';
  end if;
  return query
  select
    a.id as account_id,
    a.account_number,
    a.name,
    a.type,
    case
      when a.type = 'revenue' then coalesce(t.total_credit, 0) - coalesce(t.total_debit, 0)
      else coalesce(t.total_debit, 0) - coalesce(t.total_credit, 0)
    end as amount
  from accounts a
  left join (
    select jl.account_id, sum(jl.debit) as total_debit, sum(jl.credit) as total_credit
    from journal_lines jl
    join journal_entries je
      on je.id = jl.journal_entry_id
     and je.status = 'posted'
     and je.organization_id = p_org_id
     and je.entry_date between p_start_date and p_end_date
    join journal_entry_tags jt on jt.journal_entry_id = je.id and jt.tag_id = p_tag_id
    group by jl.account_id
  ) t on t.account_id = a.id
  where a.organization_id = p_org_id
    and a.type in ('revenue', 'expense')
  order by a.account_number;
end;
$$;

revoke execute on function get_income_statement_for_tag(uuid, date, date, uuid) from public, anon;

-- ----------------------------------------------------------------------------
-- restore_organization as of 20260101000101, with tags, entry tags and
-- rules; a backup's old categorization_rules are carried over as above.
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

-- ----------------------------------------------------------------------------
-- Saving a rule with its triggers and actions in one go (new when p_rule
-- has no id). Runs as the caller, so row-level security decides.
-- ----------------------------------------------------------------------------

create or replace function save_rule(p_org_id uuid, p_rule jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_id uuid := (p_rule->>'id')::uuid;
begin
  if v_id is null then
    insert into rules (organization_id, group_id, name, priority, is_active, strict, stop_processing)
    values (p_org_id, (p_rule->>'group_id')::uuid, p_rule->>'name', coalesce((p_rule->>'priority')::int, 10),
            coalesce((p_rule->>'is_active')::boolean, true), coalesce((p_rule->>'strict')::boolean, true),
            coalesce((p_rule->>'stop_processing')::boolean, false))
    returning id into v_id;
  else
    update rules
       set group_id = (p_rule->>'group_id')::uuid,
           name = p_rule->>'name',
           priority = coalesce((p_rule->>'priority')::int, priority),
           is_active = coalesce((p_rule->>'is_active')::boolean, is_active),
           strict = coalesce((p_rule->>'strict')::boolean, strict),
           stop_processing = coalesce((p_rule->>'stop_processing')::boolean, stop_processing)
     where id = v_id and organization_id = p_org_id;
    if not found then
      raise exception 'Rule not found';
    end if;
    delete from rule_triggers where rule_id = v_id;
    delete from rule_actions where rule_id = v_id;
  end if;

  insert into rule_triggers (organization_id, rule_id, position, field, operator, value, negate)
  select p_org_id, v_id, (t.ord - 1)::int, t.val->>'field', t.val->>'operator', t.val->>'value',
         coalesce((t.val->>'negate')::boolean, false)
    from jsonb_array_elements(coalesce(p_rule->'triggers', '[]'::jsonb)) with ordinality as t(val, ord);

  insert into rule_actions (organization_id, rule_id, position, action_type, payload)
  select p_org_id, v_id, (a.ord - 1)::int, a.val->>'action_type', coalesce(a.val->'payload', '{}'::jsonb)
    from jsonb_array_elements(coalesce(p_rule->'actions', '[]'::jsonb)) with ordinality as a(val, ord);

  return v_id;
end;
$$;

revoke execute on function save_rule(uuid, jsonb) from public, anon;
