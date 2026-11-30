-- Fix foreign key constraint on transactions.debt_id to set null on delete
alter table public.transactions
  drop constraint if exists transactions_debt_id_fkey,
  add constraint transactions_debt_id_fkey
    foreign key (debt_id)
    references public.debts(id)
    on delete set null;

-- Also ensure transactions.category_id sets null on delete
alter table public.transactions
  drop constraint if exists transactions_category_id_fkey,
  add constraint transactions_category_id_fkey
    foreign key (category_id)
    references public.categories(id)
    on delete set null;

