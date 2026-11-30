-- Render the placeholder locally after verifying the project and Auth user.
-- On a clean project include this immediately after 00004 in the same transaction.
-- A pre-existing enrollment for a different owner aborts the transaction.
do $$
declare verified_owner uuid := '<OWNER_AUTH_UUID>'::uuid;
begin
  if not exists (select 1 from auth.users where id=verified_owner) then
    raise exception 'The verified user must first exist in this project';
  end if;
  insert into expense_private.owner_account (user_id) values (verified_owner)
    on conflict (singleton) do nothing;
  if not exists (select 1 from expense_private.owner_account where user_id=verified_owner) then
    raise exception 'A different owner is already enrolled';
  end if;
end;
$$;
