-- Additive integrity guards for an approved independent workspace. Existing rows are preserved.
-- Serialize new posting checks so concurrent devices cannot each consume the same refundable balance
-- or attach two different postings to the same subscription occurrence.
create or replace function expense_private.validate_phase_two_posting()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  ref_text text;
  occurrence text;
  source public.transactions%rowtype;
  refunded numeric;
begin
  if tg_op = 'DELETE' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(old.user_id::text, 0));
    return old;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if tg_op = 'UPDATE' then
    if (
      new.user_id is distinct from old.user_id or new.account_id is distinct from old.account_id
      or new.amount_cents is distinct from old.amount_cents or new.type is distinct from old.type
      or new.debt_id is distinct from old.debt_id or new.occurred_at is distinct from old.occurred_at
    ) and exists (
      select 1 from public.transactions r where r.user_id=old.user_id and r.type='income'
        and strpos(r.note, '[refund:' || old.id::text || ']')>0
    ) then
      raise exception 'A credited expense cannot be changed';
    end if;
  end if;

  ref_text := substring(new.note from '\[refund:([^]]+)\]');
  if ref_text is not null then
    if ref_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or new.type <> 'income' or new.debt_id is not null or new.amount_cents <= 0 then
      raise exception 'Invalid refund posting';
    end if;
    select * into source from public.transactions where user_id=new.user_id and id=ref_text::uuid;
    if not found or source.type <> 'expense' or source.debt_id is not null or source.account_id is null
        or source.account_id is distinct from new.account_id
        or coalesce(source.note,'') ~ '\[(reconcile|split|payment-split|write-off|payable-repayment):'
        or (new.occurred_at at time zone 'Asia/Kolkata')::date < (source.occurred_at at time zone 'Asia/Kolkata')::date then
      raise exception 'Refund requires an eligible original expense';
    end if;
    select coalesce(sum(r.amount_cents),0) into refunded from public.transactions r
      where r.user_id=new.user_id and r.type='income' and r.id<>new.id
        and strpos(r.note,'[refund:' || ref_text || ']')>0;
    if refunded + new.amount_cents > source.amount_cents then
      raise exception 'Refund exceeds the remaining refundable amount';
    end if;
  end if;

  occurrence := substring(new.note from '\[subscription:([^]]+)\]');
  if tg_op = 'UPDATE' then
    if substring(old.note from '\[subscription:([^]]+)\]') is not null
        and occurrence is distinct from substring(old.note from '\[subscription:([^]]+)\]') then
      raise exception 'This posting is already linked to a subscription occurrence';
    end if;
  end if;
  if occurrence is not null then
    if new.type <> 'expense' or new.debt_id is not null or new.account_id is null or new.amount_cents <= 0 then
      raise exception 'Invalid subscription payment';
    end if;
    if exists (select 1 from public.transactions t where t.user_id=new.user_id and t.id<>new.id
      and strpos(t.note,'[subscription:' || occurrence || ']')>0) then
      raise exception 'This subscription occurrence already has a payment';
    end if;
  end if;
  return new;
end;
$$;
create trigger expense_phase_two_posting_guard
before insert or update or delete on public.transactions
for each row execute function expense_private.validate_phase_two_posting();

create or replace function expense_private.check_deleted_refund_source()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from public.transactions t where t.id=old.id and t.user_id=old.user_id)
    and exists (select 1 from public.transactions r where r.user_id=old.user_id and r.type='income'
      and strpos(r.note,'[refund:' || old.id::text || ']')>0) then
    raise exception 'Deleting this expense would orphan a refund';
  end if;
  return null;
end;
$$;
create constraint trigger expense_refund_source_present
after delete on public.transactions deferrable initially deferred
for each row execute function expense_private.check_deleted_refund_source();
