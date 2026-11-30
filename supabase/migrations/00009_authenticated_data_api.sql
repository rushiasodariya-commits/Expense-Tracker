-- Explicit opt-in for the authenticated, RLS-scoped transactional sync RPC.
-- Supabase projects can omit default Data API grants on new tables.
revoke all privileges on table
  public.user_settings, public.accounts, public.categories, public.debts,
  public.transactions, public.budgets, public.budget_categories, public.subscriptions,
  public.receipt_presets, public.friends, public.events, public.event_links,
  public.friend_legacy_links, public.shared_activity, public.savings_goals,
  public.savings_activity, public.receipts
from public, anon;

grant select, insert, update, delete on table
  public.user_settings, public.accounts, public.categories, public.debts,
  public.transactions, public.budgets, public.budget_categories, public.subscriptions,
  public.receipt_presets, public.friends, public.events, public.event_links,
  public.friend_legacy_links, public.shared_activity, public.savings_goals,
  public.savings_activity, public.receipts
to authenticated;
