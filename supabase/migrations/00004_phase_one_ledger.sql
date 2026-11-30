-- Review and apply only to the owner's independent project after backup and enrollment.
-- Existing transactions, dates, debts, and original migrations are intentionally preserved.
alter table public.transactions drop constraint if exists transactions_type_check;
alter table public.transactions add constraint transactions_type_check
  check (type in ('income','expense','transfer_in','transfer_out')) not valid;
-- Friend-paid expenses affect personal spending and what is owed, with no bank posting.
alter table public.transactions alter column account_id drop not null;
alter table public.transactions add constraint transactions_account_or_friend_paid
  check (account_id is not null or (type='expense' and debt_id is not null and
    coalesce(strpos(note,'[friend-paid:' || debt_id::text || ']'),0)>0)) not valid;

alter table public.budget_categories add column if not exists id uuid default gen_random_uuid();
alter table public.budget_categories alter column id set not null;
create unique index if not exists budget_categories_sync_id on public.budget_categories (id);

create schema if not exists expense_private;
revoke all on schema expense_private from public;
create table if not exists expense_private.owner_account (
  user_id uuid primary key references auth.users(id),
  singleton boolean not null unique default true check (singleton)
);
revoke all on table expense_private.owner_account from public, anon, authenticated;
create table if not exists expense_private.applied_change (
  user_id uuid not null references auth.users(id),
  request_id text not null,
  primary key (user_id, request_id)
);
revoke all on table expense_private.applied_change from public, anon, authenticated;

create or replace function public.is_expense_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from expense_private.owner_account where user_id=auth.uid());
$$;
revoke all on function public.is_expense_owner() from public, anon;
grant execute on function public.is_expense_owner() to authenticated;

do $$
declare
  table_name text;
begin
  foreach table_name in array array['user_settings','accounts','categories','debts','transactions',
    'subscriptions','budgets','budget_categories','receipt_presets'] loop
    execute format('create policy "expense workspace owner" on public.%I as restrictive for all to authenticated using (public.is_expense_owner()) with check (public.is_expense_owner())', table_name);
  end loop;
end;
$$;

-- Validate ownership across child links on new or changed rows and leave legacy rows visible.
create or replace function expense_private.check_links()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  row_data jsonb := to_jsonb(new);
  owner uuid;
  linked_id uuid;
  target text;
  field text;
  pair text[];
  belongs boolean;
begin
  if tg_table_name = 'budget_categories' then
    select user_id into owner from public.budgets where id=new.budget_id;
    if owner is null then raise exception 'Budget owner could not be verified'; end if;
  else
    owner := (row_data->>'user_id')::uuid;
  end if;
  foreach pair slice 1 in array array[['account_id','accounts'], ['category_id','categories'], ['debt_id','debts']] loop
    field := pair[1]; target := pair[2];
    linked_id := (row_data->>field)::uuid;
    if linked_id is null then continue; end if;
    if tg_op='UPDATE' and (to_jsonb(old)->>field) is not distinct from (row_data->>field)
        and (to_jsonb(old)->>'user_id') is not distinct from (row_data->>'user_id') then continue; end if;
    execute format('select exists(select 1 from public.%I where id=$1 and user_id=$2)', target) into belongs using linked_id, owner;
    if not belongs then raise exception 'Linked record does not belong to the workspace'; end if;
  end loop;
  return new;
end;
$$;

create trigger expense_posting_owner before insert or update of user_id,account_id,category_id,debt_id
  on public.transactions for each row execute function expense_private.check_links();
create trigger expense_subscription_owner before insert or update of user_id,account_id,category_id
  on public.subscriptions for each row execute function expense_private.check_links();
create trigger expense_preset_owner before insert or update of user_id,category_id
  on public.receipt_presets for each row execute function expense_private.check_links();
create trigger expense_budget_link_owner before insert or update of budget_id,category_id
  on public.budget_categories for each row execute function expense_private.check_links();

-- Separate the replay receipt from the invoker's write privileges. A rejected batch also
-- rolls back its receipt, and a successful retry returns without writing the rows again.
create or replace function public.claim_expense_change(request_id text)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_expense_owner() or request_id is null or length(request_id) > 150 then
    raise exception 'Workspace access denied';
  end if;
  insert into expense_private.applied_change values (auth.uid(),request_id) on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.claim_expense_change(text) from public, anon;
grant execute on function public.claim_expense_change(text) to authenticated;

-- PowerSync submits all CRUD entries in one Postgres transaction. RLS remains in force.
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
begin
  if not public.is_expense_owner() then raise exception 'Workspace access denied'; end if;
  if jsonb_typeof(changes) is distinct from 'array' then raise exception 'Invalid changes'; end if;
  if not public.claim_expense_change(request_id) then return; end if;
  for change in select value from jsonb_array_elements(changes) loop
    table_name := change->>'table';
    if not coalesce(table_name = any(array['user_settings','accounts','categories','debts','transactions',
        'subscriptions','budgets','budget_categories','receipt_presets']), false) then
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
