-- Multi-user edition only. The existing row/parent and Storage folder policies
-- continue to constrain every request to auth.uid().
create function public.has_expense_workspace()
returns boolean language sql stable security definer set search_path = ''
as $$
  select (auth.jwt()->>'role') is not distinct from 'authenticated'
    and (auth.jwt()->'is_anonymous') is not distinct from 'false'::jsonb
    and exists (select 1 from auth.users u where u.id = auth.uid() and not u.is_anonymous);
$$;
revoke all on function public.has_expense_workspace() from public, anon;
grant execute on function public.has_expense_workspace() to authenticated;

-- Reuse the existing policies and atomic upload code on this dedicated backend.
create or replace function public.is_expense_owner()
returns boolean language sql stable security invoker set search_path = ''
as $$
  select public.has_expense_workspace();
$$;

create index expense_transaction_user_id on public.transactions(user_id);
create index expense_debt_user_id on public.debts(user_id);
create index expense_category_user_id on public.categories(user_id);
create index expense_budget_user_id on public.budgets(user_id);
create index expense_subscription_user_id on public.subscriptions(user_id);
create index expense_receipt_preset_user_id on public.receipt_presets(user_id);
