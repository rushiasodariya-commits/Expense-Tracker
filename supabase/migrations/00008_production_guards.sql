-- Review and test on an independent project before applying. Changes are additive
-- safeguards or replacements for unsafe legacy behavior. No financial rows are rewritten.
do $$
declare job record;
begin
  if to_regclass('cron.job') is not null then
    for job in select jobid from cron.job where jobname in ('process-subscriptions','hard-delete-expired-accounts') loop
      perform cron.unschedule(job.jobid);
    end loop;
  end if;
end;
$$;

-- Closing an account must never cascade into its transaction history.
alter table public.transactions drop constraint transactions_account_id_fkey;
alter table public.transactions add constraint transactions_account_owner_fkey
  foreign key(user_id,account_id) references public.accounts(user_id,id) on delete restrict not valid;

create or replace function expense_private.protect_default_category()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if old.is_default_uncategorized and not new.is_default_uncategorized then
    raise exception 'The default category is protected';
  end if;
  return new;
end;
$$;
create trigger expense_protect_default_category before update of is_default_uncategorized on public.categories
for each row execute function expense_private.protect_default_category();

-- Keep the qualified legacy trigger, with an invoker and explicit owner predicates.
create or replace function public.reassign_before_category_delete()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare fallback uuid;
begin
  if old.is_default_uncategorized then raise exception 'The default category is protected'; end if;
  select id into fallback from public.categories where user_id=old.user_id and is_default_uncategorized
    order by created_at,id limit 1;
  update public.transactions set category_id=fallback where user_id=old.user_id and category_id=old.id;
  update public.subscriptions set category_id=fallback where user_id=old.user_id and category_id=old.id;
  update public.receipt_presets set category_id=fallback where user_id=old.user_id and category_id=old.id;
  return old;
end;
$$;
alter function public.handle_new_user() set search_path = '';
revoke all on function public.handle_new_user() from public,anon,authenticated;
revoke all on function public.reassign_before_category_delete() from public,anon,authenticated;

-- Restrictive defense in depth for this bucket. Existing permissive policies for
-- unrelated buckets cannot grant access to owner files here.
create policy expense_receipt_bucket_no_anon on storage.objects as restrictive for all to anon
using (bucket_id <> 'expense-receipts') with check (bucket_id <> 'expense-receipts');
create policy expense_receipt_bucket_isolation on storage.objects as restrictive for all to authenticated
using (bucket_id <> 'expense-receipts' or
  ((storage.foldername(name))[1]=auth.uid()::text and public.is_expense_owner()))
with check (bucket_id <> 'expense-receipts' or
  ((storage.foldername(name))[1]=auth.uid()::text and public.is_expense_owner()));

-- Serialize shared adjustments and savings writes for a workspace. Validate final
-- reserves after a full batch, so a paired transfer can be written in either order.
create or replace function expense_private.lock_planning_owner()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if tg_op='DELETE' then
    perform pg_advisory_xact_lock(hashtextextended(old.user_id::text,41862));
    return old;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,41862));
  return new;
end;
$$;
create trigger expense_serialize_shared before insert or update or delete on public.shared_activity
  for each row execute function expense_private.lock_planning_owner();
create trigger expense_serialize_savings before insert or update or delete on public.savings_activity
  for each row execute function expense_private.lock_planning_owner();

create or replace function expense_private.validate_shared_refunds()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  original jsonb;
  entry jsonb := new.payload::jsonb;
  source_id uuid;
  combined numeric;
begin
  if entry->>'kind' not in ('refund','correction') then return new; end if;
  source_id := (entry->>'source')::uuid;
  select s.payload::jsonb into original from public.shared_activity s where s.user_id=new.user_id and s.id=source_id;
  if original->>'kind' is distinct from 'bill' then raise exception 'Refund requires its original shared bill'; end if;
  select coalesce(sum((s.payload::jsonb->>'amount')::numeric),0) into combined
    from public.shared_activity s where s.user_id=new.user_id and s.payload::jsonb->>'source'=source_id::text
      and s.payload::jsonb->>'kind' in ('refund','correction');
  if combined > (original->>'amount')::numeric then raise exception 'Shared refunds exceed the bill'; end if;
  return new;
end;
$$;
create constraint trigger expense_shared_refund_limit after insert or update on public.shared_activity
  deferrable initially deferred for each row execute function expense_private.validate_shared_refunds();

create or replace function expense_private.validate_savings_reserve()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  reserved numeric;
  balance numeric;
begin
  if exists(select 1 from public.savings_activity s where s.user_id=new.user_id and s.account_id=new.account_id
    group by s.goal_id having sum(s.delta_cents)<0) then raise exception 'Savings withdrawals exceed a goal allocation'; end if;
  if new.delta_cents <= 0 then return new; end if;
  select coalesce(sum(s.delta_cents),0) into reserved from public.savings_activity s where s.user_id=new.user_id and s.account_id=new.account_id;
  select a.starting_balance_cents + coalesce((select sum(case when t.type in ('income','transfer_in') then t.amount_cents else -t.amount_cents end)
    from public.transactions t where t.user_id=new.user_id and t.account_id=a.id),0) into balance
    from public.accounts a where a.user_id=new.user_id and a.id=new.account_id;
  if balance is null or reserved>balance then raise exception 'Savings reservations exceed account cash'; end if;
  return new;
end;
$$;
create constraint trigger expense_savings_reserve after insert or update on public.savings_activity
  deferrable initially deferred for each row execute function expense_private.validate_savings_reserve();

-- Keep a vanished or inaccessible PATCH queued instead of acknowledging a no-op.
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
