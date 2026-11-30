-- Identifies policies, functions and ledger structure without reading row values.
with relations as (
  select c.oid, n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where c.relkind='r' and (n.nspname in ('public','expense_private')
    or (n.nspname='storage' and c.relname='objects'))
), catalog_items(kind, schema_name, object_name, detail_name, definition) as (
  select 'table', r.nspname, r.relname, '', jsonb_build_array(r.relrowsecurity, r.relforcerowsecurity,
    has_table_privilege('anon', r.oid, 'SELECT'), has_table_privilege('anon', r.oid, 'INSERT,UPDATE,DELETE'),
    has_table_privilege('authenticated', r.oid, 'SELECT'), has_table_privilege('authenticated', r.oid, 'INSERT,UPDATE,DELETE'))
  from relations r
  union all
  select 'column', r.nspname, r.relname, a.attname, jsonb_build_array(a.attnum,
    format_type(a.atttypid,a.atttypmod), a.attnotnull, pg_get_expr(d.adbin,d.adrelid))
  from relations r join pg_attribute a on a.attrelid=r.oid
  left join pg_attrdef d on d.adrelid=r.oid and d.adnum=a.attnum
  where a.attnum>0 and not a.attisdropped and r.nspname<>'storage'
  union all
  select 'constraint', r.nspname, r.relname, c.conname, jsonb_build_array(pg_get_constraintdef(c.oid),c.convalidated)
  from relations r join pg_constraint c on c.conrelid=r.oid where r.nspname<>'storage'
  union all
  select 'policy', p.schemaname, p.tablename, p.policyname, jsonb_build_array(p.permissive,p.roles,p.cmd,p.qual,p.with_check)
  from pg_policies p join relations r on r.nspname=p.schemaname and r.relname=p.tablename
  union all
  select 'trigger', n.nspname, c.relname, t.tgname, jsonb_build_array(t.tgenabled,pg_get_triggerdef(t.oid))
  from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
  where not t.tgisinternal and (n.nspname='public' or (n.nspname='auth' and c.relname='users'))
  union all
  select 'function', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
    jsonb_build_array(p.prosrc,p.prosecdef,p.proconfig,p.provolatile,has_function_privilege('anon',p.oid,'EXECUTE'),
      has_function_privilege('authenticated',p.oid,'EXECUTE'))
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','expense_private')
)
