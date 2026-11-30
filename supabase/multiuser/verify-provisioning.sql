-- Run after schema and publication setup on the verified shared project.
begin read only;

with synced_tables as (
  select unnest(array['user_settings','accounts','categories','transactions','debts','budgets','budget_categories',
    'subscriptions','receipt_presets','friends','events','event_links','friend_legacy_links','shared_activity',
    'savings_goals','savings_activity','receipts']) as name
), catalog as (
  select t.name, c.oid, c.relrowsecurity from synced_tables t
  left join pg_namespace n on n.nspname = 'public'
  left join pg_class c on c.relnamespace = n.oid and c.relname = t.name
)
select (select count(*) from catalog where relrowsecurity) = 17 as all_tables_rls,
       (select count(*) from catalog where not has_table_privilege('anon', oid, 'SELECT')) = 17 as signed_out_reads_blocked,
       to_regprocedure('public.has_expense_workspace()') is not null as shared_account_gate_exists,
       exists (select 1 from storage.buckets where id='expense-receipts' and not public and file_size_limit=2500000
         and allowed_mime_types=array['image/jpeg']) as private_jpeg_bucket,
       exists (select 1 from pg_publication where pubname='powersync' and not puballtables) as publication_restricted,
       (select array_agg(tablename::text order by tablename::text) from pg_publication_tables
         where pubname='powersync' and schemaname='public') = (select array_agg(name order by name) from synced_tables)
         and (select count(*) from pg_publication_tables where pubname='powersync') = 17 as correct_publication_tables,
       (select count(*) from catalog where has_table_privilege('powersync_role', oid, 'SELECT')
         and not has_table_privilege('powersync_role', oid, 'INSERT,UPDATE,DELETE,TRUNCATE')) = 17 as replication_reads_only;

rollback;
