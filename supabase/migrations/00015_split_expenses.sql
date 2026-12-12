begin;
set local lock_timeout = '3s';

-- Preserve historical rows. New names and renames use the same owner lock as the ledger.
create or replace function expense_private.check_friend_name()
returns trigger language plpgsql security invoker set search_path=''
as $$
declare normalized text := lower(normalize(btrim(regexp_replace(new.name, '\s+', ' ', 'g')), NFKC));
begin
  if tg_op='UPDATE' and new.name=old.name then return new; end if;
  if exists (
    select 1 from public.friends f where f.user_id=new.user_id and f.id<>new.id
      and lower(normalize(btrim(regexp_replace(f.name, '\s+', ' ', 'g')), NFKC))=normalized
  ) then raise exception 'A friend already uses this name'; end if;
  return new;
end;
$$;

-- Match the largest-remainder apportionment used by the existing multi-payer ledger.
create or replace function public.expense_split_owner_positions(entry jsonb)
returns table(person text, amount numeric)
language sql immutable security invoker set search_path=''
as $$
  with overrides as (
    select part->>'person' as person, (part->>'amount')::numeric as amount
    from jsonb_array_elements(entry->'ownerDelta') part
  ), balances as (
    select k as person, sum(delta) as position
    from (
      select p->>'person' k, (p->>'amount')::numeric delta from jsonb_array_elements(entry->'paid') p
      union all
      select p->>'person', -(p->>'amount')::numeric from jsonb_array_elements(entry->'shares') p
    ) legs group by k
  ), eligible as (
    select b.person, abs(b.position) as weight, m.position as mine
    from balances b join balances m on m.person='self'
    where b.person<>'self' and b.position*m.position<0
  ), fractions as (
    select e.person, e.mine, e.weight*abs(e.mine) as product, sum(e.weight) over() as divisor from eligible e
  ), whole as (
    select f.person, f.mine, div(f.product,f.divisor) as base, mod(f.product,f.divisor) as remainder from fractions f
  )
  select o.person,o.amount from overrides o
  union all
  select w.person, (w.base + case when row_number() over(order by w.remainder desc,w.person collate "C")
      <= abs(w.mine)-sum(w.base) over() then 1 else 0 end) * sign(w.mine) *
      case when entry->>'kind' in ('correction','refund') then -1 else 1 end
  from whole w where not (entry ? 'ownerDelta');
$$;

create or replace function expense_private.check_shared_allocations()
returns trigger language plpgsql security invoker set search_path=''
as $$
declare
  owner_id uuid := case when tg_op='DELETE' then old.user_id else new.user_id end;
  entry jsonb;
begin
  if tg_table_name='shared_activity' and tg_op<>'DELETE' then
    entry := new.payload::jsonb;
    if exists (
      select 1 from jsonb_array_elements((entry->'paid') || (entry->'shares') || coalesce(entry->'ownerDelta','[]'::jsonb)) p
      where p->>'person'<>'self' and not exists (
        select 1 from public.friends f where f.user_id=owner_id and f.id::text=p->>'person')
    ) then raise exception 'A shared participant is unavailable'; end if;
  elsif tg_table_name='friends' then
    if exists (
      select 1 from public.shared_activity s,
        lateral jsonb_array_elements((s.payload::jsonb->'paid') || (s.payload::jsonb->'shares') ||
          coalesce(s.payload::jsonb->'ownerDelta','[]'::jsonb)) p
      where s.user_id=owner_id and p->>'person'=old.id::text
    ) then raise exception 'This friend still has shared history'; end if;
    return null;
  end if;

  if exists (
    with journal as (
      select s.id, s.occurred_at, s.payload::jsonb as payload from public.shared_activity s where s.user_id=owner_id
    ), payments as (
      select j.*, case when j.payload->'paid'->0->>'person'='self' then -1 else 1 end as direction,
        case when j.payload->'paid'->0->>'person'='self' then j.payload->'shares'->0->>'person'
          else j.payload->'paid'->0->>'person' end as friend
      from journal j where j.payload->>'kind'='settlement' and j.payload ? 'allocations'
        and not (j.payload ? 'source') and not exists (
          select 1 from journal r where r.payload->>'kind'='settlement' and r.payload->>'source'=j.id::text)
    ), portions as (
      select p.id, p.occurred_at, p.direction, p.friend, a->>'bill' as bill, (a->>'amount')::numeric as amount
      from payments p cross join lateral jsonb_array_elements(p.payload->'allocations') a
    ), totals as (
      select bill, friend, direction, sum(amount) as amount, min(occurred_at) as paid_at
      from portions group by bill,friend,direction
    ), invalid_payment as (
      select 1 from payments p left join portions a on a.id=p.id
      group by p.id,p.payload,p.direction,p.friend
      having count(a.bill)=0 or count(a.bill)<>count(distinct a.bill) or min(a.amount)<=0
        or sum(a.amount)<>(p.payload->>'amount')::numeric or p.friend is null or p.friend='self'
        or jsonb_array_length(p.payload->'paid')<>1 or jsonb_array_length(p.payload->'shares')<>1
        or p.payload->'paid'->0->>'person'=p.payload->'shares'->0->>'person'
        or (p.payload->'paid'->0->>'amount')::numeric<>(p.payload->>'amount')::numeric
        or (p.payload->'shares'->0->>'amount')::numeric<>(p.payload->>'amount')::numeric
    )
    select 1 from invalid_payment
    union all
    select 1 from totals t left join journal b on b.id::text=t.bill and b.payload->>'kind'='bill'
    where b.id is null or (b.occurred_at at time zone 'Asia/Kolkata')::date > (t.paid_at at time zone 'Asia/Kolkata')::date
      or t.amount > t.direction * (
        coalesce((select sum(p.amount) from public.expense_split_owner_positions(b.payload) p where p.person=t.friend),0)
        + coalesce((select sum(p.amount) from journal r cross join lateral public.expense_split_owner_positions(r.payload) p
          where r.payload->>'source'=t.bill and r.payload->>'kind' in ('refund','correction') and p.person=t.friend),0))
    union all
    select 1 from payments p where p.payload ? 'linkedPosting' and not exists (
      select 1 from public.transactions t where t.user_id=owner_id and t.id::text=p.payload->>'linkedPosting'
        and t.account_id::text=p.payload->>'account' and t.amount_cents=(p.payload->>'amount')::numeric
        and t.debt_id is null and t.type=(case when p.direction=1 then 'income' else 'expense' end)
        and strpos(t.note,'[shared-settlement:' || p.id::text || ']')>0
        and (strpos(t.note,'[payment-ref:')>0 or strpos(t.note,'[sms-import:')>0)
        and (t.occurred_at at time zone 'Asia/Kolkata')::date=(p.occurred_at at time zone 'Asia/Kolkata')::date
    )
  ) then raise exception 'Shared settlement no longer matches its original balances or account movement'; end if;
  return null;
end;
$$;

revoke all on function expense_private.check_friend_name() from public, anon, authenticated;
revoke all on function expense_private.check_shared_allocations() from public, anon, authenticated;
revoke all on function public.expense_split_owner_positions(jsonb) from public, anon;
grant execute on function public.expense_split_owner_positions(jsonb) to authenticated;
drop trigger if exists expense_serialize_friends on public.friends;
create trigger expense_serialize_friends before insert or update or delete on public.friends
  for each statement execute function expense_private.serialize_upi_ledger();
drop trigger if exists expense_friend_name on public.friends;
create trigger expense_friend_name before insert or update of name on public.friends
  for each row execute function expense_private.check_friend_name();
drop trigger if exists expense_friend_history on public.friends;
create constraint trigger expense_friend_history after delete on public.friends
  deferrable initially deferred for each row execute function expense_private.check_shared_allocations();
drop trigger if exists expense_shared_allocations on public.shared_activity;
create constraint trigger expense_shared_allocations after insert or update or delete on public.shared_activity
  deferrable initially deferred for each row execute function expense_private.check_shared_allocations();
drop trigger if exists expense_linked_settlement_payment on public.transactions;
create constraint trigger expense_linked_settlement_payment after update or delete on public.transactions
  deferrable initially deferred for each row
  when (strpos(old.note,'[shared-settlement:')>0) execute function expense_private.check_shared_allocations();
create unique index if not exists expense_linked_settlement_once
  on public.shared_activity(user_id,(payload::jsonb->>'linkedPosting'))
  where payload::jsonb ? 'linkedPosting';
commit;
