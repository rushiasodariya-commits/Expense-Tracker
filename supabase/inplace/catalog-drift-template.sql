-- Read-only comparison with the restored production archive. Run on the verified project.
-- Output contains catalog object names and fingerprints, never function bodies or ledger rows.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;
set local statement_timeout = '15s';

{{CATALOG_ITEMS}},
expected as (
  select item->>0 as kind, item->>1 as schema_name, item->>2 as object_name,
    item->>3 as detail_name, item->4 as definition
  from jsonb_array_elements($restored_catalog$
{{ARCHIVE_ITEMS}}
$restored_catalog$::jsonb) item
),
live as (
{{SAFE_CATALOG_FIELDS}}
),
differences as (
  select kind, schema_name, object_name, detail_name,
    case when e.kind is null then 'live_only' when l.kind is null then 'archive_only' else 'changed' end as difference,
    (
      select jsonb_object_agg(key, jsonb_build_object('archive', a.value, 'live', b.value) order by key)
      from jsonb_each(coalesce(e.definition, '{}'::jsonb)) a full join
        jsonb_each(coalesce(l.definition, '{}'::jsonb)) b using (key)
      where a.value is distinct from b.value
    ) as fields
  from expected e full join live l using (kind, schema_name, object_name, detail_name)
  where e.definition is distinct from l.definition
)
select current_setting('server_version') as postgres_version,
  (select catalog_seal from ({{CATALOG_SEAL_SELECT}}) seal) = '{{ARCHIVE_SEAL}}' as original_catalog_matches,
  (select count(*) from expected) as archive_catalog_items,
  (select count(*) from live) as live_catalog_items,
  count(*) as difference_count,
  coalesce(jsonb_agg(to_jsonb(d) order by kind collate "C", schema_name collate "C",
    object_name collate "C", detail_name collate "C"), '[]'::jsonb) as differences
{{DIAGNOSTIC_TAIL}};

rollback;
