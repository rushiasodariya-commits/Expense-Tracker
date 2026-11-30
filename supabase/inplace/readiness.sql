-- Read-only catalog comparison. Run on the verified existing database before preparing migration approval.
begin read only;

select current_setting('wal_level') as wal_level,
       (select count(*) from expense_private.owner_account) as registered_owner_count,
       exists(select 1 from expense_private.owner_account o join auth.identities i on i.user_id=o.user_id where i.provider='google') as owner_has_google,
       exists(select 1 from storage.buckets where id='expense-receipts' and not public and file_size_limit=2500000
         and allowed_mime_types=array['image/jpeg']) as receipt_bucket_matches,
       to_regprocedure('public.has_expense_workspace()') is null as shared_gate_absent;

select schemaname, tablename from pg_publication_tables where pubname='powersync' order by schemaname,tablename;

select relname, relrowsecurity, has_table_privilege('anon',pg_class.oid,'SELECT') as anon_select
from pg_class join pg_namespace on pg_namespace.oid=relnamespace
where nspname='public' and relkind='r' order by relname;

select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies
where schemaname='public' or (schemaname='storage' and tablename='objects') order by schemaname,tablename,policyname;

select pg_get_functiondef('public.is_expense_owner()'::regprocedure) as owner_gate,
       pg_get_functiondef('public.apply_expense_changes(text,jsonb)'::regprocedure) as upload_rpc;

rollback;
