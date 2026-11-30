-- Read-only audit of an initialized pilot after the initial migration guard stops.
-- Reports counts and booleans. No account identifiers or financial records are returned.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;
set local statement_timeout = '15s';

do $inspect_pilot$
declare
  membership jsonb := '{}'::jsonb;
  registration jsonb := '{}'::jsonb;
begin
  if to_regclass('expense_private.workspace_members') is not null then
    select jsonb_build_object('total', count(*), 'enabled', count(*) filter (where m.enabled),
      'owner_enabled', coalesce(bool_or(m.enabled and o.user_id is not null), false),
      'nonowner_enabled', count(*) filter (where m.enabled and o.user_id is null),
      'nonowner_enabled_without_google', count(*) filter (where m.enabled and o.user_id is null and
        not exists (select 1 from auth.users u join auth.identities i on i.user_id=u.id
          where u.id=m.user_id and not u.is_anonymous and i.provider='google')))
    into membership
    from expense_private.workspace_members m left join expense_private.owner_account o using (user_id);
  end if;
  if to_regclass('expense_private.workspace_registration') is not null then
    select jsonb_build_object('closed', count(*)=1 and coalesce(bool_and(singleton and not open_to_google), false))
    into registration from expense_private.workspace_registration;
  end if;
  perform set_config('expense_pilot_audit.membership', membership::text, true);
  perform set_config('expense_pilot_audit.registration', registration::text, true);
end $inspect_pilot$;

with catalog as (
{{CATALOG_QUERY}}
), expected_publication(schemaname,tablename) as (
  values ('public','user_settings'), ('public','accounts'), ('public','categories'), ('public','transactions'),
    ('public','debts'), ('public','budgets'), ('public','budget_categories'), ('public','subscriptions'),
    ('public','receipt_presets'), ('public','friends'), ('public','events'), ('public','event_links'),
    ('public','friend_legacy_links'), ('public','shared_activity'), ('public','savings_goals'),
    ('public','savings_activity'), ('public','receipts'), ('expense_private','workspace_members')
), publication as (
  select p.schemaname, p.tablename, p.rowfilter,
    cardinality(p.attnames)=(select count(*) from pg_attribute a
      where a.attrelid=to_regclass(format('%I.%I',p.schemaname,p.tablename)) and a.attnum>0 and not a.attisdropped) as all_columns
  from pg_publication_tables p where pubname='powersync'
), role_check as (
  select r.oid, r.rolcanlogin and r.rolreplication and r.rolbypassrls
    and not (r.rolsuper or r.rolcreatedb or r.rolcreaterole) as attributes_match
  from pg_roles r where r.rolname='powersync_role'
), receipt_objects as (
  select name, metadata from storage.objects where bucket_id='expense-receipts'
), owner_account as (
  select user_id from expense_private.owner_account
), state as (
select catalog_seal='{{OWNER_ONLY_SEAL}}' as owner_only_catalog_matches,
  catalog_seal='{{PILOT_SEAL}}' as pilot_catalog_matches,
  catalog_seal='{{PILOT_CRLF_SEAL}}' as pilot_catalog_crlf_matches,
  current_setting('wal_level')='logical' as wal_is_logical,
  (select count(*) from publication) as published_tables,
  (select count(*) from publication where schemaname='expense_private' and tablename='workspace_members')=1 as membership_published,
  exists(select 1 from pg_publication p where pubname='powersync' and not puballtables and pubinsert and pubupdate and pubdelete and pubtruncate)
    and (select count(*) from publication)=18
    and not exists (select 1 from expected_publication e left join publication p using (schemaname,tablename)
      where p.tablename is null or p.rowfilter is not null or p.all_columns is not true) as pilot_publication_matches,
  coalesce((select attributes_match and has_schema_privilege(r.oid,'public','USAGE')
    and has_schema_privilege(r.oid,'expense_private','USAGE')
    and not has_schema_privilege(r.oid,'expense_private','CREATE')
    and not exists (select 1 from expected_publication e
      left join pg_namespace n on n.nspname=e.schemaname
      left join pg_class c on c.relnamespace=n.oid and c.relname=e.tablename
      where c.oid is null or not has_table_privilege(r.oid,c.oid,'SELECT')
        or has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))
    and not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='expense_private' and c.relkind='r' and c.relname<>'workspace_members'
        and has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    from role_check r), false) as scoped_replication_role_matches,
  (select count(*) from owner_account)=1 and exists (select 1 from owner_account o
    join auth.users u on u.id=o.user_id join auth.identities i on i.user_id=o.user_id
    where not u.is_anonymous and i.provider='google'
      and encode(sha256(convert_to(o.user_id::text,'UTF8')),'hex')='{{OWNER_HASH}}') as original_google_owner_matches,
  (select count(*) from auth.users) as auth_users,
  current_setting('expense_pilot_audit.registration')::jsonb->'closed' as workspace_registration_closed,
  current_setting('expense_pilot_audit.membership')::jsonb as membership,
  exists(select 1 from storage.buckets where id='expense-receipts' and not public and file_size_limit=2500000
    and allowed_mime_types=array['image/jpeg'])
    and not exists(select 1 from public.receipts r left join receipt_objects o
      on o.name=r.user_id::text || '/' || r.id::text || '.jpg'
      where r.uploaded=1 and r.removed=0 and (o.name is null or o.metadata->>'size' is distinct from r.size::text))
    and not exists(select 1 from receipt_objects o where not exists(select 1 from owner_account a
      where split_part(o.name,'/',1)=a.user_id::text and split_part(o.name,'/',2) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$'
        and length(o.name)=77)) as original_private_storage_matches,
  (select count(*) from receipt_objects) as receipt_objects_now
from catalog
)
select state.*, coalesce((pilot_catalog_matches or pilot_catalog_crlf_matches) and wal_is_logical and pilot_publication_matches
  and scoped_replication_role_matches and original_google_owner_matches
  and workspace_registration_closed='true'::jsonb and membership->'owner_enabled'='true'::jsonb
  and (membership->>'nonowner_enabled')::int between 0 and 2
  and (membership->>'nonowner_enabled_without_google')::int=0
  and original_private_storage_matches and receipt_objects_now=0, false) as pilot_database_verified
from state;

rollback;
