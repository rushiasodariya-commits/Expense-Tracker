-- Apply only to an approved independent workspace after taking a backup.
alter table public.subscriptions
  add column if not exists anchor_date date,
  add column if not exists ended_at timestamptz;

-- Phase 2 records bills only after confirmation. If the legacy cron job was
-- activated on this independent project, disable it separately before rollout.
-- Guard deterministic import/occurrence retries against overwriting a confirmed posting.
create or replace function expense_private.keep_confirmed_posting()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if (strpos(coalesce(old.note,''),'[payment-ref:') > 0
      or strpos(coalesce(old.note,''),'[subscription:') > 0
      or strpos(coalesce(old.note,''),'[reconcile:') > 0)
     and (new.created_at is distinct from old.created_at or new.user_id is distinct from old.user_id) then
    raise exception 'Payment already recorded with different confirmation';
  end if;
  return new;
end;
$$;

create trigger expense_confirmed_posting
before update on public.transactions
for each row execute function expense_private.keep_confirmed_posting();
