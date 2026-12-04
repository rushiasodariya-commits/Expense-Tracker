-- Read-only. Run on the approved target after installing migration 00010.
begin read only;
select
  coalesce((select c.relrowsecurity from pg_catalog.pg_class c where c.oid='public.transactions'::regclass), false)
    and not pg_catalog.has_table_privilege('anon', 'public.transactions', 'SELECT') as transactions_private,
  exists(select 1 from pg_catalog.pg_trigger
    where tgrelid='public.transactions'::regclass and tgname='expense_before_statement_guard' and tgenabled in ('O','A'))
    and to_regprocedure('expense_private.guard_statement_posting()') is not null as statement_guard_installed,
  exists(select 1 from pg_catalog.pg_index where indexrelid=to_regclass('public.expense_statement_reference')
    and indisunique and indisvalid) as reference_index_ready,
  exists(select 1 from pg_catalog.pg_publication_tables
    where pubname='powersync' and schemaname='public' and tablename='transactions') as transactions_published,
  coalesce(strpos(pg_catalog.pg_get_functiondef(to_regprocedure('public.apply_expense_changes(text,jsonb)')),
    'statement_previous_note')>0, false) as statement_uploads_guarded,
  coalesce(strpos(pg_catalog.pg_get_functiondef(to_regprocedure('expense_private.validate_phase_two_posting()')),
    'reimbursement')>0, false) as reimbursement_guard_installed;
rollback;
