-- Optional read-only rehearsal check after confirming the independent project.
-- These are database role simulations. A separate Auth-issued second-user JWT
-- is still needed to test the real Data API, Storage and PowerSync boundaries.
begin read only;

do $$
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
end;
$$;

set local role authenticated;

select not public.is_expense_owner() as nonowner_denied,
       not exists(select 1 from public.accounts) as no_accounts,
       not exists(select 1 from public.transactions) as no_transactions,
       not exists(select 1 from public.receipts) as no_receipts,
       not exists(select 1 from storage.objects where bucket_id='expense-receipts') as no_receipt_objects;

rollback;
