-- Emergency return to owner-only access. Ledger records, Auth and receipt objects stay intact.
begin;
set local lock_timeout = '3s';
update expense_private.workspace_registration set open_to_google=false where singleton;
update expense_private.workspace_members m set enabled=false
where enabled and not exists (select 1 from expense_private.owner_account o where o.user_id=m.user_id);
commit;
