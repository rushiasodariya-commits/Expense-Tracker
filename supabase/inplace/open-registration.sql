-- Run only after the hosted pilot and release approval, on the verified existing project.
begin;
set local lock_timeout = '3s';
update expense_private.workspace_registration set open_to_google=true where singleton;
commit;
