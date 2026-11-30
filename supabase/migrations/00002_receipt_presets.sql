create table public.receipt_presets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  vendor text not null,
  amount_cents bigint,
  category_id uuid references public.categories(id) on delete set null,
  note text not null,
  created_at timestamptz not null default now()
);

alter table public.receipt_presets enable row level security;
create policy "owns row" on public.receipt_presets for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- If you are using a Supabase publication for PowerSync, run this as well:
-- alter publication powersync add table public.receipt_presets;
