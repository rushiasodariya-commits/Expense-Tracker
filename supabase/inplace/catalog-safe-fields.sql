select c.kind, c.schema_name, c.object_name, c.detail_name,
  jsonb_object_agg(field.name, case when field.fingerprint and value.item <> 'null'::jsonb
    then to_jsonb(encode(sha256(convert_to(value.item::text,'UTF8')), 'hex')) else value.item end) as definition
from catalog_items c
cross join lateral jsonb_array_elements(c.definition) with ordinality as value(item, position)
join (values
  ('table', 1, 'rls_enabled', false), ('table', 2, 'rls_forced', false),
  ('table', 3, 'anon_select', false), ('table', 4, 'anon_any_write', false),
  ('table', 5, 'authenticated_select', false), ('table', 6, 'authenticated_any_write', false),
  ('column', 1, 'physical_position', false), ('column', 2, 'data_type', false),
  ('column', 3, 'not_null', false), ('column', 4, 'default_sha256', true),
  ('constraint', 1, 'definition_sha256', true), ('constraint', 2, 'validated', false),
  ('policy', 1, 'permissive', false), ('policy', 2, 'roles', false), ('policy', 3, 'operation', false),
  ('policy', 4, 'using_sha256', true), ('policy', 5, 'with_check_sha256', true),
  ('trigger', 1, 'enabled', false), ('trigger', 2, 'definition_sha256', true),
  ('function', 1, 'body_sha256', true), ('function', 2, 'security_definer', false),
  ('function', 3, 'settings_sha256', true), ('function', 4, 'volatility', false),
  ('function', 5, 'anon_execute', false), ('function', 6, 'authenticated_execute', false)
) field(kind, position, name, fingerprint) on field.kind=c.kind and field.position=value.position
group by c.kind, c.schema_name, c.object_name, c.detail_name
