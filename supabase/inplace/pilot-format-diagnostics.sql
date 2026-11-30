-- Compare only raw hashes of exact candidate texts for the three reviewed pilot functions.
-- Other changes, including any ACL or settings change, remain unexplained.
, coalesce(jsonb_agg(jsonb_build_object('function', d.object_name, 'format', variant.format)
    order by d.object_name collate "C") filter (where variant.format is not null), '[]'::jsonb) as verified_format_differences
, count(*) filter (where variant.format is null) as unexplained_differences
from differences d
left join jsonb_to_recordset('{{FORMAT_VARIANTS}}'::jsonb) variant(function_name text, format text, sha256 text)
  on d.kind='function' and d.schema_name='public' and d.detail_name='' and d.difference='changed'
  and d.object_name=variant.function_name and (d.fields - 'body_sha256')='{}'::jsonb
  and d.fields->'body_sha256'->>'live'=variant.sha256
