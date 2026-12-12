begin;
set local lock_timeout = '3s';

alter table public.upi_payments add column sms_method text
  check (sms_method in ('bank','upi','card','atm','transfer','repayment'));

-- Reuse the existing owner authorization, evidence merge and ledger matching.
-- An SMS uses its own id as capture_key to avoid notification-style fuzzy merges.
create function public.ingest_sms_observations(expected_owner uuid, observations jsonb)
returns text[] language plpgsql security definer set search_path=''
as $$
declare
  owner_id uuid := expense_private.upi_owner(expected_owner);
  event jsonb;
  event_id text;
  method text;
  posted timestamptz;
  payment uuid;
  acknowledged text[] := array[]::text[];
  normal jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(observations) is distinct from 'array' or jsonb_array_length(observations)>100 then
    raise exception 'Invalid SMS batch';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,0));
  for event in select value from jsonb_array_elements(observations) loop
    event_id := event->>'id';
    method := event->>'sms_method';
    posted := (event->>'posted_at')::timestamptz;
    if not coalesce(event_id ~ '^[0-9a-f]{64}$' and
      method in ('bank','upi','card','atm','transfer','repayment') and
      posted between timestamptz '2000-01-01' and now()+interval '1 day', false)
      or (event - array['id','capture_key','source','posted_at','detected_at','sms_method','direction','kind','status',
        'debit','confidence','amount_cents','party','account_suffix','reference','original_reference','occurred_on','occurred_at']) <> '{}'::jsonb then
      raise exception 'Invalid structured SMS';
    end if;
    if event_id=any(acknowledged) then continue; end if;
    acknowledged := array_append(acknowledged,event_id);
    if exists(select 1 from expense_private.upi_observations o where o.user_id=owner_id and o.id=event_id) then
      continue;
    end if;
    if coalesce(event->>'amount_cents', event->>'reference', event->>'original_reference') is null then
      -- Keep a review marker even when the alert contained no usable financial fields.
      insert into public.upi_payments(user_id,kind,direction,payment_status,sources,confidence,
        first_detected_at,last_posted_at,occurred_on,sms_method)
      values (owner_id,'payment','unknown','unknown',array['com.snapwork.hdfc'],0,
        posted,posted,(posted at time zone 'Asia/Kolkata')::date,method)
      returning id into payment;
      insert into expense_private.upi_observations(user_id,id,capture_key,payment_id,posted_at,expires_at)
      values(owner_id,event_id,event_id,payment,posted,'infinity');
    else
      normal := normal || jsonb_build_array(event || jsonb_build_object('capture_key',event_id,'source','com.snapwork.hdfc'));
    end if;
  end loop;
  if jsonb_array_length(normal)>0 then
    perform public.ingest_upi_notifications(owner_id, normal);
    update expense_private.upi_observations o set expires_at='infinity'
      from jsonb_array_elements(normal) e
      where o.user_id=owner_id and o.id=e->>'id';
    with methods as (
      select o.payment_id, case when bool_or(e->>'sms_method'='repayment') then 'repayment'
        else min(e->>'sms_method') end as method
      from jsonb_array_elements(normal) e join expense_private.upi_observations o
        on o.user_id=owner_id and o.id=e->>'id' group by o.payment_id
    )
    update public.upi_payments p set sms_method=case when m.method='repayment' then m.method else coalesce(p.sms_method,m.method) end
      from methods m where p.user_id=owner_id and p.id=m.payment_id;
  end if;
  return acknowledged;
end;
$$;
revoke all on function public.ingest_sms_observations(uuid,jsonb) from public, anon;
grant execute on function public.ingest_sms_observations(uuid,jsonb) to authenticated;

create function public.preview_sms_observations(expected_owner uuid, observations jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  owner_id uuid := expense_private.upi_owner(expected_owner);
  event jsonb;
  ref text;
  flow text;
  amount bigint;
  occurred timestamptz;
  mapped_account uuid;
  refs text[];
  inbox_matches int;
  exact_postings int;
  possible_postings int;
  results jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(observations) is distinct from 'array' or jsonb_array_length(observations)>100 then
    raise exception 'Invalid SMS preview batch';
  end if;
  for event in select value from jsonb_array_elements(observations) loop
    if not coalesce(event->>'id' ~ '^[0-9a-f]{64}$',false) then raise exception 'Invalid SMS preview identity'; end if;
    if exists(select 1 from expense_private.upi_observations o where o.user_id=owner_id and o.id=event->>'id') then
      results := results || jsonb_build_object(event->>'id','existing');
      continue;
    end if;
    ref := event->>'reference';
    flow := event->>'direction';
    amount := (event->>'amount_cents')::bigint;
    occurred := coalesce((event->>'occurred_at')::timestamptz,
      (event->>'occurred_on')::date::timestamp at time zone 'Asia/Kolkata', (event->>'posted_at')::timestamptz);
    mapped_account := (event->>'mapped_account')::uuid;
    select count(*) into inbox_matches from public.upi_payments p
      where p.user_id=owner_id and p.kind=event->>'kind' and ref is not null and p.reference=ref
        and (p.direction=flow or p.direction='unknown' or flow='unknown')
        and (p.amount_cents=amount or p.amount_cents is null or amount is null)
        and (p.account_suffix=event->>'account_suffix' or p.account_suffix is null or event->>'account_suffix' is null)
        and (p.temporary_until is null or p.temporary_until>now())
        and abs(extract(epoch from p.last_posted_at-(event->>'posted_at')::timestamptz))<=2678400;
    refs := case when ref is null then array[]::text[] when flow='outgoing'
      then array[expense_private.upi_ref_token(owner_id,'expense',ref)::text]
      else array[expense_private.upi_ref_token(owner_id,'income',ref)::text,
        expense_private.upi_ref_token(owner_id,'refund',ref)::text] end;
    select count(*) filter (where e.exact), count(*) filter (where not e.exact and
        abs(extract(epoch from t.occurred_at-occurred))<=129600 and
        (cardinality(refs)=0 or coalesce(t.note,'') !~ '\\[(payment-ref|stmt-token):'))
      into exact_postings, possible_postings
      from public.transactions t
      cross join lateral (select exists(select 1 from unnest(refs) token where
        strpos(coalesce(t.note,''),'[payment-ref:' || token || ']')>0 or
        strpos(coalesce(t.note,''),'[stmt-token:' || token || ']')>0) as exact) e
      where t.user_id=owner_id and (mapped_account is null or t.account_id=mapped_account)
        and t.amount_cents=amount and flow in ('incoming','outgoing')
        and (t.type in ('income','transfer_in'))=(flow='incoming')
        and t.occurred_at between occurred-interval '31 days' and occurred+interval '31 days';
    results := results || jsonb_build_object(event->>'id',case
      when inbox_matches>1 or exact_postings>1 then 'review'
      when inbox_matches=1 or exact_postings=1 then 'existing'
      when possible_postings>0 or mapped_account is null or flow='unknown' or amount is null
        or (event->>'confidence')::integer<=35 or event->>'status' in ('pending','failed','cancelled','debited_unresolved')
        or event->>'sms_method'='repayment' then 'review'
      else 'new' end);
  end loop;
  return results;
end;
$$;
revoke all on function public.preview_sms_observations(uuid,jsonb) from public, anon;
grant execute on function public.preview_sms_observations(uuid,jsonb) to authenticated;

create function expense_private.enforce_sms_repayment_transfer()
returns trigger language plpgsql set search_path=''
as $$
begin
  if new.sms_method='repayment' and new.kind='payment' and new.review_status='confirmed'
    and new.confirmation_id is distinct from old.confirmation_id and new.classification is not null
    and new.classification<>'transfer' then
    raise exception 'Review credit card repayments as transfers' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function expense_private.enforce_sms_repayment_transfer() from public, anon, authenticated;
create trigger sms_repayment_transfer before update of confirmation_id on public.upi_payments
  for each row execute function expense_private.enforce_sms_repayment_transfer();

commit;
