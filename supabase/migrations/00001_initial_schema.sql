-- Enable needed extensions
create extension if not exists pgcrypto;
create extension if not exists pg_cron;
create extension if not exists pg_net; -- needed for edge functions from pg_cron

-- One row per user, extends auth.users
create table public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  base_currency text not null default 'USD',
  has_seen_tutorial boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  starting_balance_cents bigint not null default 0,
  is_hidden boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  icon text not null default 'circle',
  is_default_uncategorized boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  borrower_name text not null,
  original_amount_cents bigint not null,
  balance_remaining_cents bigint not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_cents bigint not null,
  type text not null check (type in ('income','expense')),
  occurred_at timestamptz not null default now(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  category_id uuid references public.categories(id),
  debt_id uuid references public.debts(id),
  note text,
  created_at timestamptz not null default now()
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  amount_cents bigint not null,
  category_id uuid references public.categories(id),
  account_id uuid references public.accounts(id),
  recurrence_interval text not null check (recurrence_interval in ('daily','weekly','monthly','yearly')),
  next_due_date date not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  target_amount_cents bigint not null,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.budget_categories (
  budget_id uuid not null references public.budgets(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  modifier numeric(3,2) not null default 1.00 check (modifier between 0 and 1),
  primary key (budget_id, category_id)
);

-- Row Level Security
alter table public.user_settings enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.debts enable row level security;
alter table public.transactions enable row level security;
alter table public.subscriptions enable row level security;
alter table public.budgets enable row level security;
alter table public.budget_categories enable row level security;

create policy "owns row" on public.user_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.accounts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.categories for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.debts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.transactions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.subscriptions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owns row" on public.budgets for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "owns row" on public.budget_categories for all
using (exists (select 1 from public.budgets b where b.id = budget_id and b.user_id = auth.uid()))
with check (exists (select 1 from public.budgets b where b.id = budget_id and b.user_id = auth.uid()));

-- Onboarding Trigger
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into public.user_settings (user_id) values (new.id);

  insert into public.categories (user_id, name, icon, is_default_uncategorized)
  values (new.id, 'Uncategorized', 'help-circle', true);

  insert into public.categories (user_id, name, icon) values
    (new.id, 'Food', 'utensils'),
    (new.id, 'Utilities', 'plug'),
    (new.id, 'Transport', 'car'),
    (new.id, 'Rent', 'home'),
    (new.id, 'Entertainment', 'film');

  insert into public.accounts (user_id, name) values (new.id, 'Cash');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Category Deletion Failsafe
create or replace function public.reassign_before_category_delete()
returns trigger language plpgsql security definer as $$
declare
  v_uncat_id uuid;
begin
  if old.is_default_uncategorized then
    raise exception 'Cannot delete the Uncategorized category';
  end if;

  select id into v_uncat_id from public.categories
  where user_id = old.user_id and is_default_uncategorized = true;

  update public.transactions set category_id = v_uncat_id where category_id = old.id;
  update public.subscriptions set category_id = v_uncat_id where category_id = old.id;
  delete from public.budget_categories where category_id = old.id;

  return old;
end;
$$;

create trigger before_category_delete
  before delete on public.categories
  for each row execute procedure public.reassign_before_category_delete();

-- Soft delete + 10-day hard delete
select cron.schedule(
  'hard-delete-expired-accounts',
  '0 3 * * *',
  $$ delete from auth.users where id in (
       select user_id from public.user_settings
       where deleted_at is not null and deleted_at < now() - interval '10 days'
     ); $$
);

-- Edge function trigger for subscriptions (will be defined in edge function, but we need the cron job here)
-- Note: Replace '<YOUR_SUPABASE_PROJECT_URL>' with your actual URL when deploying, or use pg_net.
-- However, for the sake of simplicity, we can also trigger a local function, but the requirements
-- asked for pg_cron to invoke a Supabase Edge Function.

select cron.schedule(
  'process-subscriptions',
  '0 2 * * *', -- Run daily at 2am
  $$
  select net.http_post(
      url:='https://<YOUR_SUPABASE_PROJECT_REF>.supabase.co/functions/v1/generate-subscription-transactions',
      headers:='{"Content-Type": "application/json", "Authorization": "Bearer <YOUR_SUPABASE_SERVICE_ROLE_KEY>"}'::jsonb
  ) as request_id;
  $$
);
