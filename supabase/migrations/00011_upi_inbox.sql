begin;
set local lock_timeout = '3s';

create table public.upi_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('payment','refund','reversal')),
  direction text not null check (direction in ('incoming','outgoing','unknown')),
  payment_status text not null check (payment_status in
    ('unknown','pending','successful','failed','cancelled','debited_unresolved','reversed','refunded')),
  review_status text not null default 'unreviewed' check (review_status in ('unreviewed','later','dismissed','confirmed','reconciled')),
  amount_cents bigint check (amount_cents between 1 and 999999999999),
  currency text not null default 'INR' check (currency='INR'),
  party text check (length(party) between 2 and 70 and party !~ '[[:cntrl:]@<>]' and party !~ '[0-9]{5}'),
  account_suffix text check (account_suffix ~ '^[0-9]{4}$'),
  reference text check (reference ~ '^[0-9]{12}$' and reference <> '000000000000'),
  original_reference text check (original_reference ~ '^[0-9]{12}$' and original_reference <> '000000000000'),
  sources text[] not null check (cardinality(sources) between 1 and 5),
  confidence smallint not null check (confidence between 0 and 100),
  occurred_on date,
  occurred_at timestamptz,
  first_detected_at timestamptz not null,
  last_posted_at timestamptz not null,
  debit_observed boolean not null default false,
  decision_status text check (decision_status in ('successful','failed','cancelled')),
  decision_at timestamptz,
  temporary_until timestamptz,
  review_after timestamptz,
  related_payment_id uuid,
  posting_id uuid,
  ledger_group_id uuid,
  account_id uuid,
  category_id uuid,
  booked_amount_cents bigint check (booked_amount_cents between 1 and 999999999999),
  classification text,
  reviewed_at timestamptz,
  confirmation_id uuid,
  version integer not null default 1 check (version>0)
);

create index upi_inbox_owner_time on public.upi_payments (user_id, last_posted_at desc, id);
create index upi_reference_owner on public.upi_payments (user_id, reference, kind, direction) where reference is not null;
create index upi_reversal_owner on public.upi_payments (user_id, original_reference, related_payment_id) where kind='reversal';
create index upi_confirmed_party on public.upi_payments (user_id, party, reviewed_at desc) where review_status='confirmed';

alter table public.upi_payments enable row level security;
revoke all on public.upi_payments from public, anon, authenticated;
grant select on public.upi_payments to authenticated;
create policy upi_read_own on public.upi_payments for select to authenticated using (
  user_id=auth.uid() and public.is_expense_owner()
  and (temporary_until is null or temporary_until>now())
);

-- Keep only short-lived observation identities for replay and Android notification updates.
create table expense_private.upi_observations (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (id ~ '^[0-9a-f]{64}$'),
  capture_key text not null check (capture_key ~ '^[0-9a-f]{64}$'),
  payment_id uuid references public.upi_payments(id) on delete set null,
  posted_at timestamptz not null,
  expires_at timestamptz not null,
  primary key(user_id,id)
);
create index upi_observation_key on expense_private.upi_observations(user_id,capture_key,posted_at);
alter table expense_private.upi_observations enable row level security;
revoke all on expense_private.upi_observations from public, anon, authenticated;

create function expense_private.upi_owner(expected_owner uuid)
returns uuid language plpgsql stable security invoker set search_path=''
as $$
begin
  if auth.uid() is null or expected_owner is distinct from auth.uid() or not public.is_expense_owner() then
    raise exception 'Workspace access denied' using errcode='42501';
  end if;
  return auth.uid();
end;
$$;
revoke all on function expense_private.upi_owner(uuid) from public, anon, authenticated;

-- A strong, unambiguous match to a failed or debited payment can close the inbox pair
-- when it has no ledger effect. A previously booked payment needs explicit reconciliation.
create function expense_private.upi_match_reversals(owner_id uuid)
returns void language plpgsql security invoker set search_path=''
as $$
declare
  reversal public.upi_payments%rowtype;
  original public.upi_payments%rowtype;
  matches uuid[];
begin
  for reversal in
    select * from public.upi_payments r
    where r.user_id=owner_id and r.kind='reversal' and r.payment_status='reversed'
      and r.related_payment_id is null and r.review_status in ('unreviewed','later')
      and coalesce(r.original_reference,r.reference) is not null and r.amount_cents is not null
  loop
    select array_agg(p.id) into matches from public.upi_payments p
      where p.user_id=owner_id and p.kind='payment' and p.direction='outgoing'
        and p.reference=coalesce(reversal.original_reference,reversal.reference)
        and (p.amount_cents=reversal.amount_cents or p.booked_amount_cents=reversal.amount_cents)
        and (p.account_suffix is null or reversal.account_suffix is null or p.account_suffix=reversal.account_suffix)
        and (p.review_status<>'dismissed' or p.posting_id is not null)
        and p.last_posted_at<=reversal.last_posted_at+interval '10 minutes'
        and p.last_posted_at>=reversal.last_posted_at-interval '30 days'
        and not exists (select 1 from public.upi_payments linked
          where linked.user_id=owner_id and linked.kind='reversal' and linked.related_payment_id=p.id);
    if cardinality(matches) is distinct from 1 then continue; end if;
    select * into original from public.upi_payments where id=matches[1] and user_id=owner_id;
    update public.upi_payments set related_payment_id=original.id, version=version+1
      where id=reversal.id and user_id=owner_id;
    if original.posting_id is null then
      update public.upi_payments set payment_status='reversed', review_status='reconciled', temporary_until=null,
        review_after=null, related_payment_id=reversal.id, version=version+1 where id=original.id and user_id=owner_id;
      update public.upi_payments set review_status='reconciled', review_after=null, version=version+1
        where id=reversal.id and user_id=owner_id;
    end if;
  end loop;
end;
$$;
revoke all on function expense_private.upi_match_reversals(uuid) from public, anon, authenticated;

create function public.ingest_upi_notifications(expected_owner uuid, observations jsonb)
returns text[] language plpgsql security definer set search_path=''
as $$
declare
  owner_id uuid := expense_private.upi_owner(expected_owner);
  event jsonb;
  event_id text;
  capture_fingerprint text;
  source text;
  event_kind text;
  event_status text;
  event_direction text;
  event_amount bigint;
  party_name text;
  suffix text;
  ref text;
  original_ref text;
  occurred_day date;
  occurred_time timestamptz;
  posted timestamptz;
  detected timestamptz;
  debit boolean;
  confidence_score smallint;
  existing public.upi_payments%rowtype;
  matches uuid[];
  row_id uuid;
  last_status text;
  last_decision timestamptz;
  status text;
  expiry timestamptz;
  acknowledged text[] := array[]::text[];
  source_allowlist constant text[] := array['com.google.android.apps.nbu.paisa.user','com.phonepe.app',
    'net.one97.paytm','in.org.npci.upiapp','com.snapwork.hdfc'];
begin
  if jsonb_typeof(observations) is distinct from 'array' or jsonb_array_length(observations)>100 then
    raise exception 'Invalid detection batch';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,0));
  delete from expense_private.upi_observations where user_id=owner_id and expires_at<=now();
  delete from public.upi_payments where user_id=owner_id and temporary_until<=now()
    and posting_id is null and related_payment_id is null;

  for event in select value from jsonb_array_elements(observations) loop
    event_id := event->>'id';
    capture_fingerprint := event->>'capture_key';
    source := event->>'source';
    event_kind := event->>'kind';
    event_status := event->>'status';
    event_direction := event->>'direction';
    event_amount := (event->>'amount_cents')::bigint;
    party_name := nullif(btrim(event->>'party'),'');
    suffix := event->>'account_suffix';
    ref := event->>'reference';
    original_ref := event->>'original_reference';
    occurred_day := (event->>'occurred_on')::date;
    occurred_time := (event->>'occurred_at')::timestamptz;
    posted := (event->>'posted_at')::timestamptz;
    detected := (event->>'detected_at')::timestamptz;
    debit := (event->>'debit')::boolean;
    confidence_score := (event->>'confidence')::smallint;
    if not coalesce(event_id ~ '^[0-9a-f]{64}$' and capture_fingerprint ~ '^[0-9a-f]{64}$' and source=any(source_allowlist)
      and event_kind in ('payment','refund','reversal') and event_direction in ('incoming','outgoing','unknown')
      and event_status in ('unknown','pending','successful','failed','cancelled','debited_unresolved','reversed','refunded')
      and (event_kind='payment' and event_status not in ('reversed','refunded')
        or event_kind='refund' and event_status in ('pending','refunded') and event_direction='incoming'
        or event_kind='reversal' and event_status in ('pending','reversed') and event_direction='incoming')
      and (event_amount is not null or ref is not null or original_ref is not null)
      and (event_amount is null or event_amount between 1 and 999999999999)
      and (ref is null or ref ~ '^[0-9]{12}$' and ref<>'000000000000')
      and (original_ref is null or original_ref ~ '^[0-9]{12}$' and original_ref<>'000000000000')
      and (suffix is null or suffix ~ '^[0-9]{4}$')
      and (party_name is null or (length(party_name) between 2 and 70 and party_name !~ '[[:cntrl:]@<>]' and party_name !~ '[0-9]{5}'))
      and (party_name is null or party_name !~* '\m(otp|pin|password|passcode|verification code|authentication code)\M')
      and posted between timestamptz '2000-01-01' and now()+interval '1 day'
      and detected between posted-interval '1 day' and now()+interval '1 day'
      and (occurred_day is null or occurred_day between date '2000-01-01' and (now()+interval '1 day')::date)
      and (occurred_time is null or (occurred_time at time zone 'Asia/Kolkata')::date=occurred_day)
      and confidence_score between 0 and 100 and debit is not null
      and (not debit or event_kind='payment' and event_direction='outgoing'), false) then
      raise exception 'Invalid structured detection';
    end if;
    if exists(select 1 from expense_private.upi_observations o where o.user_id=owner_id and o.id=event_id) then
      acknowledged := array_append(acknowledged,event_id);
      continue;
    end if;

    select array_agg(p.id) into matches from public.upi_payments p
      where p.user_id=owner_id and p.kind=event_kind
        and (p.direction=event_direction or p.direction='unknown' or event_direction='unknown')
        and (p.amount_cents=event_amount or p.amount_cents is null or event_amount is null)
        and (p.account_suffix=suffix or p.account_suffix is null or suffix is null)
        and (ref is not null and p.reference=ref
          or (event_kind='reversal' and original_ref is not null and p.original_reference=original_ref));
    if cardinality(matches) is distinct from 1 then
      select array_agg(distinct p.id) into matches from public.upi_payments p
        join expense_private.upi_observations o on o.user_id=p.user_id and o.payment_id=p.id
        where p.user_id=owner_id and p.kind=event_kind and o.capture_key=capture_fingerprint
          and (p.direction=event_direction or p.direction='unknown' or event_direction='unknown')
          and (p.reference=ref or p.reference is null or ref is null)
          and (p.account_suffix=suffix or p.account_suffix is null or suffix is null)
          and (p.amount_cents=event_amount or p.amount_cents is null or event_amount is null)
          and (o.posted_at=posted or (p.payment_status in ('unknown','pending','debited_unresolved')
            and o.posted_at between posted-interval '15 minutes' and posted+interval '15 minutes'
            and (p.party=party_name or p.party is null or party_name is null)));
    end if;
    existing := null;
    if cardinality(matches)=1 then select * into existing from public.upi_payments where id=matches[1] and user_id=owner_id; end if;
    last_status := existing.decision_status;
    last_decision := existing.decision_at;
    if event_status in ('successful','failed','cancelled') and
      (last_decision is null or posted>last_decision or (posted=last_decision and event_status<>'successful')) then
      last_status := event_status;
      last_decision := posted;
    end if;
    debit := debit or coalesce(existing.debit_observed,false) or event_status='debited_unresolved';
    status := case
      when existing.payment_status in ('reversed','refunded') then existing.payment_status
      when event_kind<>'payment' then event_status
      when debit and last_status is distinct from 'successful' then 'debited_unresolved'
      when last_status is not null then last_status
      when existing.payment_status='pending' or event_status='pending' then 'pending'
      else 'unknown'
    end;
    expiry := case when status in ('failed','cancelled') and existing.posting_id is null
      then coalesce(existing.temporary_until,now()+interval '3 days') end;
    if expiry is not null then party_name := null; end if;

    if existing.id is null then
      insert into public.upi_payments(user_id,kind,direction,payment_status,amount_cents,party,account_suffix,
        reference,original_reference,sources,confidence,occurred_on,occurred_at,first_detected_at,last_posted_at,
        debit_observed,decision_status,decision_at,temporary_until)
      values (owner_id,event_kind,event_direction,status,event_amount,party_name,suffix,ref,original_ref,array[source],
        confidence_score,occurred_day,occurred_time,detected,posted,debit,last_status,last_decision,expiry)
      returning id into row_id;
    else
      row_id := existing.id;
      update public.upi_payments p set payment_status=status,
        direction=case when p.direction='unknown' then event_direction else p.direction end,
        amount_cents=coalesce(p.amount_cents,event_amount),
        party=case when expiry is not null or p.review_status='dismissed' then null else coalesce(p.party,party_name) end,
        account_suffix=case when p.review_status='dismissed' then null else coalesce(p.account_suffix,suffix) end,
        reference=coalesce(p.reference,ref), original_reference=coalesce(p.original_reference,original_ref),
        sources=case when source=any(p.sources) then p.sources else array_append(p.sources,source) end,
        confidence=greatest(p.confidence,confidence_score),
        occurred_on=coalesce(p.occurred_on,occurred_day), occurred_at=coalesce(p.occurred_at,occurred_time),
        first_detected_at=least(p.first_detected_at,detected), last_posted_at=greatest(p.last_posted_at,posted),
        debit_observed=debit, decision_status=last_status, decision_at=last_decision, temporary_until=expiry,
        review_status=case
          when p.review_status='later' and p.payment_status<>status then 'unreviewed'
          when p.review_status='confirmed' and p.classification='unresolved'
            and p.payment_status='debited_unresolved' and status='successful' then 'unreviewed'
          else p.review_status end,
        version=p.version+1
      where p.id=row_id and p.user_id=owner_id;
    end if;
    insert into expense_private.upi_observations(user_id,id,capture_key,payment_id,posted_at,expires_at)
    values (owner_id,event_id,capture_fingerprint,row_id,posted,now()+case when expiry is null then interval '45 days' else interval '3 days' end);
    acknowledged := array_append(acknowledged,event_id);
  end loop;
  perform expense_private.upi_match_reversals(owner_id);
  return acknowledged;
end;
$$;
revoke all on function public.ingest_upi_notifications(uuid,jsonb) from public, anon;
grant execute on function public.ingest_upi_notifications(uuid,jsonb) to authenticated;

create function public.review_upi_payment(expected_owner uuid, payment_id uuid, expected_version integer, action text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  owner_id uuid := expense_private.upi_owner(expected_owner);
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,0));
  if action='clear' and payment_id is null then
    update public.upi_payments p set review_status='dismissed', party=null, account_suffix=null, review_after=null, version=version+1
      where p.user_id=owner_id and p.review_status in ('unreviewed','later');
    return;
  end if;
  if action is null or action not in ('later','dismiss') or payment_id is null then raise exception 'Invalid inbox action'; end if;
  update public.upi_payments p set review_status=case when action='later' then 'later' else 'dismissed' end,
    review_after=case when action='later' then now()+interval '1 day' end,
    party=case when action='later' then p.party end,
    account_suffix=case when action='later' then p.account_suffix end,
    version=p.version+1
    where p.user_id=owner_id and p.id=payment_id and p.version=expected_version
      and p.review_status in ('unreviewed','later');
  if not found then raise exception 'The payment changed. Refresh the inbox.' using errcode='40001'; end if;
end;
$$;
revoke all on function public.review_upi_payment(uuid,uuid,integer,text) from public, anon;
grant execute on function public.review_upi_payment(uuid,uuid,integer,text) to authenticated;

commit;
