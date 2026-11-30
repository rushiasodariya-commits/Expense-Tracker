-- Existing personal backend only, after backup verification and production approval.
-- Adds enrollment controls. Leaves the ledger, Auth accounts and receipt objects intact.
begin;
set local lock_timeout = '3s';

do $$
begin
  if to_regclass('expense_private.owner_account') is null
     or to_regclass('expense_private.workspace_members') is not null
     or to_regprocedure('public.has_expense_workspace()') is not null
     or to_regprocedure('public.apply_expense_changes(text,jsonb)') is null
     or not exists (select 1 from pg_publication where pubname = 'powersync' and not puballtables)
     or (select count(*) from pg_publication_tables where pubname = 'powersync' and schemaname = 'public') <> 17
     or (select count(*) from pg_publication_tables where pubname = 'powersync') <> 17
     or not exists (select 1 from storage.buckets where id = 'expense-receipts' and not public
          and file_size_limit = 2500000 and allowed_mime_types = array['image/jpeg']) then
    raise exception 'Unexpected personal workspace schema. Compare the production preflight before continuing.';
  end if;
  if (select count(*) from expense_private.owner_account) <> 1
     or not exists (select 1 from expense_private.owner_account o join auth.identities i
       on i.user_id=o.user_id where i.provider='google') then
    raise exception 'Expected the original Google-linked owner';
  end if;
end $$;

create table expense_private.workspace_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true
);
create table expense_private.workspace_registration (
  singleton boolean primary key check (singleton),
  open_to_google boolean not null default false
);
revoke all on expense_private.workspace_members, expense_private.workspace_registration from public, anon, authenticated;
alter table expense_private.workspace_members enable row level security;
alter table expense_private.workspace_registration enable row level security;
insert into expense_private.workspace_members(user_id) select user_id from expense_private.owner_account;
insert into expense_private.workspace_registration(singleton) values (true);

-- The original owner RPC, policies and write path remain compatible with the live client.
create or replace function public.is_expense_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from expense_private.owner_account where user_id=auth.uid())
    or ((auth.jwt()->>'role') is not distinct from 'authenticated'
      and (auth.jwt()->'is_anonymous') is not distinct from 'false'::jsonb
      and exists (select 1 from expense_private.workspace_members where user_id=auth.uid() and enabled));
$$;

create function public.has_expense_workspace()
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if public.is_expense_owner() then return true; end if;
  if auth.uid() is null or (auth.jwt()->>'role') is distinct from 'authenticated'
     or (auth.jwt()->'is_anonymous') is distinct from 'false'::jsonb then return false; end if;

  -- Serialize admission with closing registration during a rollback. Existing members bypass the lock.
  if not exists (select 1 from expense_private.workspace_registration where singleton and open_to_google for share)
     or not exists (select 1 from auth.users u join auth.identities i on i.user_id=u.id
       where u.id=auth.uid() and not u.is_anonymous and i.provider='google') then return false; end if;
  insert into expense_private.workspace_members(user_id) values (auth.uid()) on conflict (user_id) do nothing;
  return exists (select 1 from expense_private.workspace_members where user_id=auth.uid() and enabled);
end;
$$;
revoke all on function public.has_expense_workspace() from public, anon;
grant execute on function public.has_expense_workspace() to authenticated;

-- The local rehearsal helper may write synthetic records only as these pilot accounts.
create function public.is_expense_pilot()
returns boolean language sql stable security definer set search_path = ''
as $$
  select public.is_expense_owner()
    and not exists (select 1 from expense_private.owner_account where user_id=auth.uid())
    and exists (select 1 from expense_private.workspace_registration where singleton and not open_to_google);
$$;
revoke all on function public.is_expense_pilot() from public, anon;
grant execute on function public.is_expense_pilot() to authenticated;

-- Only the existing replication role can see this narrow membership table outside SQL functions.
grant usage on schema expense_private to powersync_role;
grant select on expense_private.workspace_members to powersync_role;
alter publication powersync add table expense_private.workspace_members;

commit;
