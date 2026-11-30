-- Phase 3 schema for an approved independent environment. This migration does not move or seed user data.
create table public.friends (
  id uuid primary key, user_id uuid not null references auth.users(id), name text not null, created_at timestamptz not null
);
create table public.events (
  id uuid primary key, user_id uuid not null references auth.users(id), name text not null,
  start_day date not null, end_day date not null check(end_day>=start_day), budget_cents bigint check(budget_cents>0),
  participants text not null, categories text not null, tags text not null, archived smallint not null check(archived in (0,1)), created_at timestamptz not null
);
create table public.event_links (
  id uuid primary key, user_id uuid not null references auth.users(id), event_id uuid not null,
  transaction_id uuid not null, unique(user_id,transaction_id)
);
create table public.friend_legacy_links (
  id uuid primary key, user_id uuid not null references auth.users(id), friend_id uuid not null,
  debt_id uuid not null, unique(user_id,debt_id)
);
create table public.shared_activity (
  id uuid primary key, user_id uuid not null references auth.users(id), occurred_at timestamptz not null, payload text not null
);
create table public.savings_goals (
  id uuid primary key, user_id uuid not null references auth.users(id), name text not null,
  target_cents bigint not null check(target_cents>0), target_day date, account_id uuid,
  archived smallint not null check(archived in (0,1)), created_at timestamptz not null
);
create table public.savings_activity (
  id uuid primary key, user_id uuid not null references auth.users(id), goal_id uuid not null,
  account_id uuid not null, other_account_id uuid, delta_cents bigint not null check(delta_cents<>0), reversal_of uuid,
  note text not null, occurred_at timestamptz not null, unique(user_id,reversal_of),
  check(other_account_id is distinct from account_id)
);
create table public.receipts (
  id uuid primary key, user_id uuid not null references auth.users(id), transaction_id uuid not null,
  name text not null, mime text not null check(mime='image/jpeg'), size integer not null check(size between 1 and 2500000),
  uploaded smallint not null check(uploaded in (-1,0,1)), removed smallint not null check(removed in (0,1)), created_at timestamptz not null
);

do $$
declare t text;
begin
  foreach t in array array['friends','events','event_links','friend_legacy_links','shared_activity','savings_goals','savings_activity','receipts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create index on public.%I (user_id)', t);
    execute format('create policy "owner only" on public.%I for all to authenticated using (user_id=auth.uid() and public.is_expense_owner()) with check (user_id=auth.uid() and public.is_expense_owner())', t);
  end loop;
end $$;

-- A private reference cannot point at another owner's record. These composite
-- constraints also defer parent/child ordering until an atomic import commits.
create unique index expense_owner_transaction_id on public.transactions(user_id,id);
create unique index expense_owner_account_id on public.accounts(user_id,id);
create unique index expense_owner_debt_id on public.debts(user_id,id);
create unique index expense_owner_event_id on public.events(user_id,id);
create unique index expense_owner_friend_id on public.friends(user_id,id);
create unique index expense_owner_goal_id on public.savings_goals(user_id,id);
create unique index expense_owner_saving_id on public.savings_activity(user_id,id);
alter table public.event_links add foreign key(user_id,event_id) references public.events(user_id,id) deferrable initially deferred,
  add foreign key(user_id,transaction_id) references public.transactions(user_id,id) deferrable initially deferred;
alter table public.friend_legacy_links add foreign key(user_id,friend_id) references public.friends(user_id,id) deferrable initially deferred,
  add foreign key(user_id,debt_id) references public.debts(user_id,id) on delete cascade deferrable initially deferred;
alter table public.savings_goals add foreign key(user_id,account_id) references public.accounts(user_id,id) deferrable initially deferred;
alter table public.savings_activity add foreign key(user_id,goal_id) references public.savings_goals(user_id,id) deferrable initially deferred,
  add foreign key(user_id,account_id) references public.accounts(user_id,id) deferrable initially deferred,
  add foreign key(user_id,other_account_id) references public.accounts(user_id,id) deferrable initially deferred,
  add foreign key(user_id,reversal_of) references public.savings_activity(user_id,id) deferrable initially deferred;

alter table public.transactions drop constraint transactions_account_or_friend_paid;
alter table public.transactions add constraint transactions_account_or_personal_share check (
  account_id is not null
  or (type='expense' and debt_id is not null and coalesce(strpos(note,'[friend-paid:' || debt_id::text || ']'),0)>0)
  or (type='expense' and debt_id is null and coalesce(note,'') ~ '\[shared-personal:[0-9a-f-]{36}\]')
  or (type='income' and debt_id is null and coalesce(note,'') ~ '\[shared-refund:[0-9a-f-]{36}\]')
) not valid;

create or replace function expense_private.check_receipt_reference()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.removed=0 and not exists (select 1 from public.transactions t where t.user_id=new.user_id and t.id=new.transaction_id) then
    raise exception 'Receipt transaction is unavailable';
  end if;
  return new;
end;
$$;
create constraint trigger expense_receipt_reference after insert or update on public.receipts
  deferrable initially deferred for each row execute function expense_private.check_receipt_reference();

create or replace function expense_private.check_receipt_cleanup()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if exists (select 1 from public.receipts r where r.user_id=old.user_id and r.transaction_id=old.id and (r.removed=0 or r.uploaded<>0)) then
    raise exception 'Remove the receipt and complete private cleanup before deleting its transaction';
  end if;
  return null;
end;
$$;
create constraint trigger expense_receipt_cleanup after delete on public.transactions
  deferrable initially deferred for each row execute function expense_private.check_receipt_cleanup();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('expense-receipts','expense-receipts',false,2500000,array['image/jpeg'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create policy "Private expense receipts" on storage.objects for all to authenticated
using (bucket_id='expense-receipts' and (storage.foldername(name))[1]=auth.uid()::text and public.is_expense_owner())
with check (bucket_id='expense-receipts' and (storage.foldername(name))[1]=auth.uid()::text and public.is_expense_owner());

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
