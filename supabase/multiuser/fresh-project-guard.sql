-- Apply this packet only to the new dedicated multi-user Supabase project.
do $$
begin
  if to_regnamespace('expense_private') is not null
     or exists (select 1 from pg_tables where schemaname = 'public')
     or exists (select 1 from auth.users)
     or exists (select 1 from storage.buckets where id = 'expense-receipts')
     or exists (select 1 from pg_publication where pubname = 'powersync') then
    raise exception 'The multi-user schema requires a new, empty project';
  end if;
end;
$$;
