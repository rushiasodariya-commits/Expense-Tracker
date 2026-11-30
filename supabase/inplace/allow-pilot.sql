-- Substitute two new synthetic testers' private Supabase Auth UUIDs locally.
begin;
set local lock_timeout = '3s';
do $$
declare
  owner_for_check uuid := null;
  testers uuid[] := array['<TEST_USER_A>'::uuid, '<TEST_USER_B>'::uuid];
  labels text[] := array['A', 'B'];
begin
  perform 1 from expense_private.workspace_registration where singleton and not open_to_google for update;
  if not found then raise exception 'Pilot requires closed enrollment'; end if;
  if owner_for_check is not null and not exists (
    select 1 from expense_private.owner_account where user_id=owner_for_check
  ) then
    raise exception 'Slot A must be the original owner for the read-only checks';
  end if;
  if cardinality(testers)=2 and testers[1]=testers[2] then
    raise exception 'Pilot accounts A and B are the same Google account';
  end if;
  for slot in 1..cardinality(testers) loop
    if exists (select 1 from expense_private.owner_account where user_id=testers[slot]) then
      raise exception 'Pilot account % is the original owner. Choose a test account.', labels[slot];
    end if;
    if not exists (select 1 from auth.users where id=testers[slot] and not is_anonymous) then
      raise exception 'Pilot account % was not found as a non-anonymous user in this Supabase project.', labels[slot];
    end if;
    if not exists (select 1 from auth.identities where user_id=testers[slot] and provider='google') then
      raise exception 'Pilot account % needs a Google sign-in in the verifier.', labels[slot];
    end if;
  end loop;
  if exists (select 1 from expense_private.workspace_members m where m.enabled and not (m.user_id=any(testers))
       and not exists (select 1 from expense_private.owner_account o where o.user_id=m.user_id)) then
    raise exception 'Pilot requires the owner and exactly the approved test accounts';
  end if;
  insert into expense_private.workspace_members(user_id) select unnest(testers)
  on conflict (user_id) do update set enabled=true;
end $$;
commit;
