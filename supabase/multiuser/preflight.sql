-- Run in the new expense-tracker-shared project's SQL Editor only.
-- This check reports counts and capabilities, without reading user records.
begin read only;

select current_setting('wal_level') as wal_level,
       to_regclass('storage.objects') is not null as storage_available,
       (select count(*) from pg_tables where schemaname = 'public') as public_tables,
       (select count(*) from auth.users) as auth_users,
       to_regnamespace('expense_private') is not null as expense_schema_exists,
       exists (select 1 from pg_publication where pubname = 'powersync') as powersync_publication_exists;

rollback;
