begin;
set local lock_timeout = '3s';

-- A failed app notice can share a reference with a recognizable HDFC alert.
-- Preserve the unverified alert for review regardless of arrival order.
alter table public.upi_payments add column unverified_bank_alert boolean not null default false;
comment on column public.upi_payments.unverified_bank_alert is
  'A structured HDFC alert was received and still requires individual verification when the app reports failure.';

create or replace function public.ingest_upi_notifications(expected_owner uuid, observations jsonb)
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
  bank_alert_for_review boolean;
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
    -- Treat the recognizable HDFC payload as review evidence. It does not attest
    -- to a posting or allow the client to bypass individual bank verification.
    bank_alert_for_review := coalesce(existing.unverified_bank_alert,false) or (
      source='com.snapwork.hdfc' and event_kind='payment' and event_status='unknown'
      and event_direction in ('incoming','outgoing') and event_amount is not null and suffix is not null and not debit
    );
    debit := debit or coalesce(existing.debit_observed,false) or event_status='debited_unresolved';
    status := case
      when existing.payment_status in ('reversed','refunded') then existing.payment_status
      when event_kind<>'payment' then event_status
      when debit and last_status is distinct from 'successful' then 'debited_unresolved'
      when bank_alert_for_review and last_status in ('failed','cancelled') then 'unknown'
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
        debit_observed,decision_status,decision_at,temporary_until,unverified_bank_alert)
      values (owner_id,event_kind,event_direction,status,event_amount,party_name,suffix,ref,original_ref,array[source],
        confidence_score,occurred_day,occurred_time,detected,posted,debit,last_status,last_decision,expiry,bank_alert_for_review)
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
        occurred_on=coalesce(p.occurred_on,occurred_day),
        occurred_at=coalesce(p.occurred_at,case when p.occurred_on is null or p.occurred_on=occurred_day then occurred_time end),
        first_detected_at=least(p.first_detected_at,detected), last_posted_at=greatest(p.last_posted_at,posted),
        debit_observed=debit, decision_status=last_status, decision_at=last_decision, temporary_until=expiry,
        unverified_bank_alert=bank_alert_for_review,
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

-- Allow manual classification of a verified credit as a reversal. Reuse the
-- existing original-debit, owner, account, amount and duplicate checks.
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('public.confirm_upi_payments(uuid,jsonb)'::regprocedure);
  before_clause constant text := $old$else movement in ('income','cashback','borrowed','friend-in','loan-in','transfer','refund','split-refund') end$old$;
  after_clause constant text := $new$else movement in ('income','cashback','borrowed','friend-in','loan-in','transfer','refund','split-refund')
              or (movement='reversal' and verified) end$new$;
begin
  if split_part(definition,before_clause,2)='' or split_part(definition,before_clause,3)<>'' then
    raise exception 'Unexpected UPI confirmation definition';
  end if;
  execute replace(definition,before_clause,after_clause);
end;
$$;

commit;
