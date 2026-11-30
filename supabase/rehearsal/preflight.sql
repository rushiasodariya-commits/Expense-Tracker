-- Catalog checks for a positively identified independent project, with approval.
-- Run from the SQL editor as an administrator. No record contents or secrets are selected.
begin read only;

select current_setting('server_version') as postgres_version,
       current_setting('wal_level') as wal_level,
       to_regclass('supabase_migrations.schema_migrations') is not null as migration_catalog_present,
       to_regclass('expense_private.owner_account') is not null as owner_registry_present,
       to_regclass('storage.objects') is not null as storage_present,
       to_regclass('cron.job') is not null as scheduler_present,
       to_regprocedure('public.is_expense_owner()') is not null as owner_rpc_present,
       to_regprocedure('public.apply_expense_changes(text,jsonb)') is not null as upload_rpc_present;

select c.relname as table_name, c.relrowsecurity as rls_enabled,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_insert,
       has_table_privilege('anon', c.oid, 'SELECT') as anonymous_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind in ('r','p')
  and c.relname in ('user_settings','accounts','categories','debts','transactions','budgets',
    'budget_categories','subscriptions','receipt_presets','friends','events','event_links',
    'friend_legacy_links','shared_activity','savings_goals','savings_activity','receipts')
order by c.relname;

select p.schemaname, p.tablename, p.policyname, p.permissive, p.roles, p.cmd
from pg_policies p where p.schemaname='public' or (p.schemaname='storage' and p.tablename='objects')
order by p.schemaname,p.tablename,p.policyname;

select c.conname,pg_get_constraintdef(c.oid) as definition,c.convalidated as validated
from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
where n.nspname='public' and t.relname='transactions'
order by c.conname;

select pubname,puballtables from pg_publication where pubname='powersync';
select schemaname,tablename from pg_publication_tables where pubname='powersync' order by schemaname,tablename;

rollback;
