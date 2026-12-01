-- Compatible with the existing transactions table, RLS policies, and sync streams.
-- Install and verify before enabling the statement import client.
begin;
set local lock_timeout = '3s';

create unique index expense_statement_reference
  on public.transactions (user_id, account_id, (substring(note from '\[stmt-ref:([0-9a-f]{64})\]')))
  where note like '%[stmt-batch:%' and note like '%[stmt-ref:%';

create or replace function expense_private.guard_statement_posting()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  batch text;
  kind text;
  fingerprint text;
  reference_hash text;
  linked text;
  prior public.transactions%rowtype;
  uuid_form constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  digest_form constant text := '^[0-9a-f]{64}$';
begin
  if tg_op='UPDATE' and coalesce(old.note, '') like '%[stmt-batch:%' then
    if new.id is distinct from old.id or new.user_id is distinct from old.user_id
      or new.account_id is distinct from old.account_id or new.amount_cents is distinct from old.amount_cents
      or new.occurred_at is distinct from old.occurred_at or new.created_at is distinct from old.created_at
      or (new.type in ('income','transfer_in')) is distinct from (old.type in ('income','transfer_in'))
      or substring(new.note from '\[stmt-batch:([^]]+)\]') is distinct from substring(old.note from '\[stmt-batch:([^]]+)\]')
      or substring(new.note from '\[stmt-fingerprint:([^]]+)\]') is distinct from substring(old.note from '\[stmt-fingerprint:([^]]+)\]')
      or substring(new.note from '\[stmt-ref:([^]]+)\]') is distinct from substring(old.note from '\[stmt-ref:([^]]+)\]')
      or (old.note like '%[stmt-edited:true]%' and coalesce(new.note, '') not like '%[stmt-edited:true]%') then
      raise exception 'Statement movement and provenance are immutable';
    end if;
  end if;
  if coalesce(new.note, '') not like '%[stmt-batch:%' then
    if coalesce(new.note, '') like '%[stmt-kind:%' then raise exception 'Statement provenance is required'; end if;
    return new;
  end if;

  batch := substring(new.note from '\[stmt-batch:([^]]+)\]');
  kind := substring(new.note from '\[stmt-kind:([^]]+)\]');
  fingerprint := substring(new.note from '\[stmt-fingerprint:([^]]+)\]');
  reference_hash := substring(new.note from '\[stmt-ref:([^]]+)\]');
  linked := substring(new.note from '\[refund:([^]]+)\]');
  if not coalesce(batch ~ uuid_form and fingerprint ~ digest_form, false)
    or pg_catalog.regexp_count(new.note, '\[stmt-batch:') <> 1
    or pg_catalog.regexp_count(new.note, '\[stmt-kind:') <> 1
    or pg_catalog.regexp_count(new.note, '\[stmt-fingerprint:') <> 1
    or pg_catalog.regexp_count(new.note, '\[(stmt-ref):') > 1
    or pg_catalog.regexp_count(new.note, '\[refund:') <> (case when linked is null then 0 else 1 end)
    or (new.note like '%[stmt-ref:%' and not coalesce(reference_hash ~ digest_form, false))
    or new.account_id is null or new.debt_id is not null
    or new.amount_cents < 1 or new.amount_cents > 999999999999
    or new.note ~ '\[(split|payment-split|transfer|write-off|friend-paid|payable-repayment|payment-ref|reconcile|shared-personal|shared-refund|shared-cash|shared-settlement|saving-transfer):'
    or not coalesce(case
      when kind in ('refund','reversal','reimbursement')
        then new.type='income' and linked ~ uuid_form and linked<>new.id::text
      when kind in ('expense','shared-expense') then new.type='expense' and linked is null
      when kind='income' then new.type='income' and linked is null
      when kind='gift' then new.type in ('expense','transfer_in') and linked is null
      when kind='lent' then new.type='transfer_out' and linked is null
      when kind='borrowed' then new.type='transfer_in' and linked is null
      when kind in ('unresolved','transfer','savings','investment','loan-repayment','verification')
        then new.type in ('transfer_in','transfer_out') and linked is null
      else false end, false)
    or (new.type in ('transfer_in','transfer_out') and new.category_id is not null) then
    raise exception 'Invalid statement posting';
  end if;

  if tg_op='INSERT' then
    -- Use the same lock as the existing refund guard. The first synced version wins
    -- when two devices import an identical movement before they can see each other.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
    select * into prior from public.transactions t where t.user_id=new.user_id and t.id=new.id;
    if found then
      if new.account_id=prior.account_id and new.amount_cents=prior.amount_cents and new.occurred_at=prior.occurred_at
        and (new.type in ('income','transfer_in'))=(prior.type in ('income','transfer_in'))
        and ((reference_hash is not null and reference_hash=substring(prior.note from '\[stmt-ref:([^]]+)\]'))
          or (reference_hash is null and batch=substring(prior.note from '\[stmt-batch:([^]]+)\]')
            and fingerprint=substring(prior.note from '\[stmt-fingerprint:([^]]+)\]'))) then
        return null;
      end if;
      raise exception 'A different posting already has this identity';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function expense_private.guard_statement_posting() from public, anon, authenticated;

create trigger expense_before_statement_guard
  before insert or update on public.transactions
  for each row execute function expense_private.guard_statement_posting();

-- The existing refund guard still enforces owner, source eligibility, date and
-- total allocation. Only explicitly classified reimbursements can cross accounts.
create or replace function expense_private.validate_phase_two_posting()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  ref_text text;
  occurrence text;
  source public.transactions%rowtype;
  refunded numeric;
begin
  if tg_op = 'DELETE' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(old.user_id::text, 0));
    return old;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if tg_op = 'UPDATE' then
    if (
      new.user_id is distinct from old.user_id or new.account_id is distinct from old.account_id
      or new.amount_cents is distinct from old.amount_cents or new.type is distinct from old.type
      or new.debt_id is distinct from old.debt_id or new.occurred_at is distinct from old.occurred_at
    ) and exists (
      select 1 from public.transactions r where r.user_id=old.user_id and r.type='income'
        and lower(substring(r.note from '\[refund:([^]]+)\]'))=old.id::text
    ) then
      raise exception 'A credited expense cannot be changed';
    end if;
  end if;

  ref_text := substring(new.note from '\[refund:([^]]+)\]');
  if ref_text is not null then
    if ref_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or new.type <> 'income' or new.debt_id is not null or new.amount_cents <= 0 then
      raise exception 'Invalid refund posting';
    end if;
    select * into source from public.transactions where user_id=new.user_id and id=ref_text::uuid;
    if not found or source.type <> 'expense' or source.debt_id is not null or source.account_id is null
        or (source.account_id is distinct from new.account_id
          and substring(new.note from '\[stmt-kind:([^]]+)\]') is distinct from 'reimbursement')
        or coalesce(source.note,'') ~ '\[(reconcile|split|payment-split|write-off|payable-repayment):'
        or (new.occurred_at at time zone 'Asia/Kolkata')::date < (source.occurred_at at time zone 'Asia/Kolkata')::date then
      raise exception 'Refund requires an eligible original expense';
    end if;
    if new.note like '%[stmt-batch:%' and (tg_op='INSERT' or
        substring(old.note from '\[refund:([^]]+)\]') is distinct from ref_text)
        and (new.category_id is distinct from source.category_id or source.note like '%[shared-personal:%') then
      raise exception 'Statement credit must use the original expense category';
    end if;
    select coalesce(sum(r.amount_cents),0) into refunded from public.transactions r
      where r.user_id=new.user_id and r.type='income' and r.id<>new.id
        and lower(substring(r.note from '\[refund:([^]]+)\]'))=lower(ref_text);
    if refunded + new.amount_cents > source.amount_cents then
      raise exception 'Refund exceeds the remaining refundable amount';
    end if;
  end if;

  occurrence := substring(new.note from '\[subscription:([^]]+)\]');
  if tg_op = 'UPDATE' then
    if substring(old.note from '\[subscription:([^]]+)\]') is not null
        and occurrence is distinct from substring(old.note from '\[subscription:([^]]+)\]') then
      raise exception 'This posting is already linked to a subscription occurrence';
    end if;
  end if;
  if occurrence is not null then
    if new.type <> 'expense' or new.debt_id is not null or new.account_id is null or new.amount_cents <= 0 then
      raise exception 'Invalid subscription payment';
    end if;
    if exists (select 1 from public.transactions t where t.user_id=new.user_id and t.id<>new.id
      and strpos(t.note,'[subscription:' || occurrence || ']')>0) then
      raise exception 'This subscription occurrence already has a payment';
    end if;
  end if;
  return new;
end;
$$;

create or replace function expense_private.check_deleted_refund_source()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from public.transactions t where t.id=old.id and t.user_id=old.user_id)
    and exists (select 1 from public.transactions r where r.user_id=old.user_id and r.type='income'
      and lower(substring(r.note from '\[refund:([^]]+)\]'))=old.id::text) then
    raise exception 'Deleting this expense would orphan a refund';
  end if;
  return null;
end;
$$;

-- Check the device's last-seen statement version after claiming the request.
-- Retries after a committed upload still acknowledge exactly once.
create or replace function public.apply_expense_changes(request_id text, changes jsonb)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  change jsonb;
  table_name text;
  row_key text;
  row_id uuid;
  operation text;
  fields jsonb;
  columns text;
  assignments text;
  updates text;
  value_columns text;
  patched bigint;
  previous_note text;
  current_note text;
begin
  if not public.is_expense_owner() then raise exception 'Workspace access denied'; end if;
  if jsonb_typeof(changes) is distinct from 'array' then raise exception 'Invalid changes'; end if;
  if not public.claim_expense_change(request_id) then return; end if;
  for change in select value from jsonb_array_elements(changes) loop
    table_name := change->>'table';
    if not coalesce(table_name = any(array['user_settings','accounts','categories','debts','transactions',
        'subscriptions','budgets','budget_categories','receipt_presets','friends','events','event_links','friend_legacy_links',
        'shared_activity','savings_goals','savings_activity','receipts']), false) then
      raise exception 'Unsupported workspace table';
    end if;
    row_key := case when table_name='user_settings' then 'user_id' else 'id' end;
    row_id := case when table_name='user_settings' then auth.uid() else (change->>'id')::uuid end;
    operation := change->>'op';
    fields := coalesce(change->'data','{}'::jsonb) - row_key;
    previous_note := change->>'statement_previous_note';
    if table_name='transactions' and previous_note is not null and operation in ('PATCH', 'DELETE') then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text, 0));
      select t.note into current_note from public.transactions t where t.id=row_id and t.user_id=auth.uid();
      if not found and operation='DELETE' then continue; end if;
      if not found or current_note is distinct from previous_note then
        raise exception 'This statement posting changed on another device';
      end if;
    end if;
    if operation='DELETE' then
      execute format('delete from public.%I where %I=$1', table_name, row_key) using row_id;
    elsif operation in ('PUT','PATCH') then
      if table_name='user_settings' then fields := fields - 'id'; end if;
      if operation='PUT' then fields := fields || jsonb_build_object(row_key,row_id); end if;
      select string_agg(format('%I',k),','),
             string_agg(format('r.%I',k),','),
             string_agg(format('%1$I=r.%1$I',k),',') filter (where k<>row_key),
             string_agg(format('%1$I=excluded.%1$I',k),',') filter (where k<>row_key)
        into columns,value_columns,assignments,updates
        from jsonb_object_keys(fields) f(k);
      if operation='PATCH' and assignments is not null then
        execute format('update public.%1$I set %2$s from jsonb_populate_record(null::public.%1$I,$1) as r where public.%1$I.%3$I=$2',
          table_name, assignments, row_key) using fields,row_id;
        get diagnostics patched = row_count;
        if patched <> 1 then raise exception 'The edited record is no longer available'; end if;
      elsif operation='PUT' then
        execute format('insert into public.%1$I (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I,$1) as r on conflict (%4$I) %5$s',
          table_name, columns, value_columns, row_key, case when updates is null then 'do nothing' else 'do update set '||updates end)
          using fields;
      end if;
    else
      raise exception 'Unsupported workspace operation';
    end if;
  end loop;
end;
$$;
revoke all on function public.apply_expense_changes(text,jsonb) from public, anon;
grant execute on function public.apply_expense_changes(text,jsonb) to authenticated;

commit;
