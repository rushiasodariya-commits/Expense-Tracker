-- Optional schema rollback only before any statement posting has synced.
-- Disable new clients and verify their offline queues are empty before running.
begin;
set local lock_timeout = '3s';
lock table public.transactions in share row exclusive mode;
do $$
begin
  if exists (select 1 from public.transactions where note like '%[stmt-batch:%') then
    raise exception 'Keep statement integrity guards after importing records; disable the feature in the client instead';
  end if;
end;
$$;
drop trigger expense_before_statement_guard on public.transactions;
drop function expense_private.guard_statement_posting();
drop index public.expense_statement_reference;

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
        and strpos(r.note, '[refund:' || old.id::text || ']')>0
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
        or source.account_id is distinct from new.account_id
        or coalesce(source.note,'') ~ '\[(reconcile|split|payment-split|write-off|payable-repayment):'
        or (new.occurred_at at time zone 'Asia/Kolkata')::date < (source.occurred_at at time zone 'Asia/Kolkata')::date then
      raise exception 'Refund requires an eligible original expense';
    end if;
    select coalesce(sum(r.amount_cents),0) into refunded from public.transactions r
      where r.user_id=new.user_id and r.type='income' and r.id<>new.id
        and strpos(r.note,'[refund:' || ref_text || ']')>0;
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
      and strpos(r.note,'[refund:' || old.id::text || ']')>0) then
    raise exception 'Deleting this expense would orphan a refund';
  end if;
  return null;
end;
$$;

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
