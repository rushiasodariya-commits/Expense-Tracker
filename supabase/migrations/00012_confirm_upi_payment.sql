begin;
set local lock_timeout = '3s';

create function expense_private.upi_ref_token(owner_id uuid, entry_type text, transaction_ref text)
returns uuid language sql immutable strict set search_path=''
as $$
  select encode(substring(set_byte(set_byte(d,6,(get_byte(d,6)&15)|128),8,(get_byte(d,8)&63)|128) for 16),'hex')::uuid
  from (select sha256(convert_to(owner_id::text || '|' || entry_type || '|' || transaction_ref,'UTF8')) d) digests
$$;
revoke all on function expense_private.upi_ref_token(uuid,text,text) from public, anon, authenticated;

-- Serialize mobile review against the ledger writes made by existing clients.
create function expense_private.serialize_upi_ledger()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if auth.uid() is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text,0));
  end if;
  return null;
end;
$$;
revoke all on function expense_private.serialize_upi_ledger() from public, anon, authenticated;
create trigger expense_serialize_upi_transactions before insert or update or delete on public.transactions
  for each statement execute function expense_private.serialize_upi_ledger();
create trigger expense_serialize_upi_shared before insert or update or delete on public.shared_activity
  for each statement execute function expense_private.serialize_upi_ledger();
create trigger expense_serialize_upi_debts before insert or update or delete on public.debts
  for each statement execute function expense_private.serialize_upi_ledger();

-- The statement importer already searches payment-ref tokens in its local workspace.
-- Enforce the same check when a statement arrives before its device sees the UPI posting.
create function expense_private.skip_existing_upi_movement()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if new.note like '%[stmt-token:%' and exists (
    select 1 from public.transactions t
    where t.user_id=new.user_id and t.id<>new.id and t.account_id=new.account_id and t.amount_cents=new.amount_cents
      and (t.type in ('income','transfer_in'))=(new.type in ('income','transfer_in'))
      and abs(extract(epoch from t.occurred_at-new.occurred_at))<=2678400
      and exists (select 1 from regexp_matches(new.note,'\[stmt-token:([0-9a-f-]{36})\]','g') token
        where strpos(t.note,'[payment-ref:' || token[1] || ']')>0)
  ) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function expense_private.skip_existing_upi_movement() from public, anon, authenticated;
create trigger expense_skip_existing_upi before insert on public.transactions
  for each row execute function expense_private.skip_existing_upi_movement();

create function public.confirm_upi_payments(expected_owner uuid, requests jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  owner_id uuid := expense_private.upi_owner(expected_owner);
  reply jsonb := '[]'::jsonb;
  request jsonb;
  payment public.upi_payments%rowtype;
  original public.upi_payments%rowtype;
  ledger public.transactions%rowtype;
  posting public.transactions%rowtype;
  counterpart public.transactions%rowtype;
  row_data jsonb;
  ledger_id uuid;
  provisional_id uuid;
  request_id uuid;
  bank_account uuid;
  category uuid;
  share_id uuid;
  share_payload text;
  share_version text;
  shared jsonb;
  split_group text;
  pieces jsonb;
  part jsonb;
  allocation_sum bigint;
  people text[];
  loan jsonb;
  debt_id uuid;
  remaining bigint;
  expected bigint;
  friend_id uuid;
  review_direction text;
  movement text;
  outcome text;
  party_name text;
  occurred timestamptz;
  amount bigint;
  refs text[];
  duplicate_ids uuid[];
  possible_ids uuid[];
  requested_ledger uuid;
  debit_or_credit bigint;
  main_count int;
  other_count int;
  personal_count int;
  corrections uuid;
  allow_possible boolean;
  verified boolean;
begin
  if jsonb_typeof(requests) is distinct from 'array' or jsonb_array_length(requests) not between 1 and 30 then
    raise exception 'Invalid confirmation batch';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,0));
  for request in select value from jsonb_array_elements(requests) loop
    select * into payment from public.upi_payments p where p.user_id=owner_id and p.id=(request->>'payment_id')::uuid;
    if not found then raise exception 'Payment unavailable' using errcode='42501'; end if;
    if payment.review_status='confirmed' then
      reply := reply || jsonb_build_array(jsonb_build_object('id',payment.id,'status','already_confirmed'));
      continue;
    end if;
    if payment.review_status not in ('unreviewed','later') or payment.version is distinct from (request->>'version')::int then
      raise exception 'Inbox version changed' using errcode='40001';
    end if;

    request_id := (request->>'request_id')::uuid;
    bank_account := (request->>'account_id')::uuid;
    category := (request->>'category_id')::uuid;
    review_direction := request->>'direction';
    movement := request->>'classification';
    party_name := request->>'party';
    occurred := (request->>'occurred_at')::timestamptz;
    amount := (request->>'amount_cents')::bigint;
    verified := coalesce((request->>'verified')::boolean,false);
    allow_possible := coalesce((request->>'distinct')::boolean,false);
    requested_ledger := (request->>'existing_id')::uuid;
    share_id := (request->>'shared_id')::uuid;
    share_payload := request->>'shared_payload';
    share_version := request->>'shared_version';
    shared := share_payload::jsonb;
    loan := nullif(request->'debt_change','null'::jsonb);
    corrections := (request->>'neutralize_id')::uuid;
    ledger_id := null;
    provisional_id := null;
    counterpart := null;
    original := null;
    outcome := 'confirmed';

    if not coalesce(request_id is not null and review_direction in ('incoming','outgoing')
      and amount between 1 and 999999999999 and occurred between timestamptz '2000-01-01' and now()+interval '1 day'
      and (party_name is null or length(party_name) between 2 and 70 and party_name !~ '[[:cntrl:]@<>]'
        and party_name !~ '[0-9]{5}' and party_name !~* '\m(otp|pin|password|passcode|verification code|authentication code)\M')
      and (payment.direction=review_direction or verified)
      and case
        when payment.kind='reversal' then payment.payment_status='reversed' and review_direction='incoming' and movement='reversal'
        when payment.kind='refund' then payment.payment_status='refunded' and review_direction='incoming' and movement in ('refund','split-refund')
        when payment.payment_status='debited_unresolved' then verified and review_direction='outgoing' and movement='unresolved'
        when payment.payment_status='successful' or (verified and payment.payment_status in ('unknown','pending')) then
          case when review_direction='outgoing' then movement in ('expense','split','lent','friend-out','loan-out','transfer','unresolved')
            else movement in ('income','cashback','borrowed','friend-in','loan-in','transfer','refund','split-refund') end
        else false
      end
      and (movement<>'unresolved' or verified),false) then
      raise exception 'The classification does not match the available evidence';
    end if;
    if not exists (select 1 from public.accounts a where a.user_id=owner_id and a.id=bank_account)
      or (category is not null and not exists (select 1 from public.categories c where c.user_id=owner_id and c.id=category)) then
      raise exception 'Payment account or category unavailable' using errcode='42501';
    end if;
    if jsonb_array_length(requests)>1 and (payment.payment_status<>'successful' or payment.kind<>'payment'
      or movement not in ('expense','income','cashback') or payment.amount_cents is distinct from amount
      or payment.direction<>review_direction or payment.confidence<70 or payment.party is null or allow_possible
      or requested_ledger is not null or payment.posting_id is not null) then
      raise exception 'This payment needs individual review';
    end if;
    if payment.posting_id is not null then
      if payment.kind<>'payment' or payment.classification is distinct from 'unresolved' or review_direction<>'outgoing'
        or payment.account_id is distinct from bank_account or payment.booked_amount_cents is distinct from amount
        or not exists (select 1 from public.transactions t where t.user_id=owner_id and t.id=payment.posting_id
          and t.account_id=bank_account and t.amount_cents=amount and t.type='expense' and t.note like '%[reconcile:%') then
        raise exception 'The original bank adjustment changed' using errcode='40001';
      end if;
      provisional_id := payment.posting_id;
    end if;

    refs := array[]::text[];
    if payment.reference is not null then
      if review_direction='outgoing' then refs := array[expense_private.upi_ref_token(owner_id,'expense',payment.reference)::text];
      else refs := array[expense_private.upi_ref_token(owner_id,'income',payment.reference)::text,
        expense_private.upi_ref_token(owner_id,'refund',payment.reference)::text];
      end if;
    end if;
    select array_agg(t.id) filter (where evidence.exact), array_agg(t.id) filter (where not evidence.exact)
      into duplicate_ids,possible_ids
      from public.transactions t
      cross join lateral (select exists (select 1 from unnest(refs) token where
        strpos(coalesce(t.note,''),'[payment-ref:' || token || ']')>0 or
        strpos(coalesce(t.note,''),'[stmt-token:' || token || ']')>0) as exact) evidence
      where t.user_id=owner_id and t.account_id=bank_account and t.amount_cents=amount
        and t.id is distinct from provisional_id
        and (t.type in ('income','transfer_in'))=(review_direction='incoming')
        and abs(extract(epoch from t.occurred_at-occurred))<=2678400
        and (evidence.exact or (abs(extract(epoch from t.occurred_at-occurred))<=129600
          and (cardinality(refs)=0 or coalesce(t.note,'') !~ '\[(payment-ref|stmt-token):')));
    if movement='reversal' and (cardinality(duplicate_ids)>0 or requested_ledger is not null) then
      raise exception 'Reconcile the recorded credit from the original ledger' using errcode='23505';
    end if;
    if provisional_id is not null and (cardinality(duplicate_ids)>0 or requested_ledger is not null) then
      raise exception 'Reconcile the additional bank movement first' using errcode='23505';
    end if;
    if requested_ledger is not null and cardinality(duplicate_ids)>0 and not requested_ledger=any(duplicate_ids) then
      raise exception 'Choose a ledger entry with the matching reference' using errcode='23505';
    end if;
    if requested_ledger is not null and not (requested_ledger=any(coalesce(duplicate_ids,array[]::uuid[]))
      or requested_ledger=any(coalesce(possible_ids,array[]::uuid[]))) then
      raise exception 'The selected duplicate is unavailable' using errcode='40001';
    end if;
    if cardinality(duplicate_ids)>1 and requested_ledger is null then
      raise exception 'More than one ledger record matches the reference' using errcode='23505';
    end if;
    if requested_ledger is not null or cardinality(duplicate_ids)=1 then
      ledger_id := coalesce(requested_ledger,duplicate_ids[1]);
      outcome := 'linked';
      movement := null;
      share_id := null;
      select * into ledger from public.transactions where user_id=owner_id and id=ledger_id;
      category := ledger.category_id;
    else
      if cardinality(possible_ids)>0 and not allow_possible then
        raise exception 'Review possible duplicates before confirming' using errcode='23505';
      end if;
      if jsonb_typeof(request->'postings') is distinct from 'array' or jsonb_array_length(request->'postings') not between 1 and 2 then
        raise exception 'Invalid ledger postings';
      end if;
      if movement='reversal' then
        select * into original from public.upi_payments p where p.user_id=owner_id
          and p.id=(request->>'source_payment_id')::uuid and p.kind='payment'
          and p.account_id=bank_account and p.booked_amount_cents=amount and p.posting_id is not null
          and p.payment_status<>'reversed' and p.id<>payment.id;
        if not found or (payment.related_payment_id is not null and payment.related_payment_id<>original.id) then
          raise exception 'The original debit is unavailable' using errcode='40001';
        end if;
        select * into ledger from public.transactions t where t.user_id=owner_id and t.id=original.posting_id
          and t.account_id=bank_account and t.amount_cents=amount and t.type in ('expense','transfer_out') and t.occurred_at<=occurred;
        if not found then raise exception 'The original ledger debit changed' using errcode='40001'; end if;
      elsif corrections is not null or request->>'source_payment_id' is not null then
        raise exception 'Unexpected payment relationship';
      end if;

      if (share_id is not null) is distinct from
        (movement in ('split','split-refund','friend-in','friend-out') or
         movement='reversal' and coalesce(original.classification in ('split','friend-out'),false)) then
        raise exception 'Invalid shared ledger movement';
      end if;
      if share_id is not null then
        if share_id<>request_id or not coalesce((shared->>'amount')::bigint=amount and (shared->>'account')::uuid=bank_account
          and nullif(shared->>'event','') is null and length(shared->>'title') between 1 and 480
          and (shared->>'kind')=case
            when movement='split' then 'bill' when movement='split-refund' then 'refund'
            when movement='reversal' and original.classification='split' then 'correction' else 'settlement' end,false)
        then raise exception 'Invalid shared ledger details'; end if;
        foreach pieces in array array[shared->'paid',shared->'shares'] loop
          if jsonb_typeof(pieces) is distinct from 'array' or jsonb_array_length(pieces) not between 1 and 26 then
            raise exception 'Invalid split allocations';
          end if;
          allocation_sum := 0;
          people := array[]::text[];
          for part in select value from jsonb_array_elements(pieces) loop
            if not coalesce((part->>'amount')::bigint between 0 and amount and (part->>'person')<>all(people)
              and (part->>'person'='self' or exists(select 1 from public.friends f where f.user_id=owner_id and f.id::text=part->>'person')),false) then
              raise exception 'A split participant or share is unavailable';
            end if;
            allocation_sum := allocation_sum+(part->>'amount')::bigint;
            people := array_append(people,part->>'person');
          end loop;
          if allocation_sum<>amount then raise exception 'Split allocations must reconcile'; end if;
        end loop;
        if movement<>'split' and share_version is distinct from (
          select encode(sha256(convert_to(coalesce(string_agg(s.id::text || ':' || s.payload,chr(10) order by s.id),''),'UTF8')),'hex')
          from public.shared_activity s where s.user_id=owner_id
        ) then raise exception 'The shared ledger changed' using errcode='40001'; end if;
        insert into public.shared_activity(id,user_id,occurred_at,payload) values (share_id,owner_id,occurred,share_payload);
      end if;

      if (loan is not null) is distinct from (movement in ('lent','borrowed','loan-in','loan-out') or
        movement='reversal' and coalesce(original.classification in ('lent','loan-out'),false)) then
        raise exception 'Invalid loan movement';
      end if;
      if loan is not null then
        debt_id := (loan->>'id')::uuid;
        remaining := (loan->>'remaining')::bigint;
        expected := (loan->>'expected')::bigint;
        if debt_id is null or remaining is null or abs(remaining)>999999999999 then raise exception 'Invalid loan balance'; end if;
        if movement in ('lent','borrowed') then
          if not coalesce(length(loan->>'name') between 1 and 80 and remaining=(case when review_direction='outgoing' then amount else -amount end),false) then
            raise exception 'Invalid new loan';
          end if;
          friend_id := (loan->>'friend_id')::uuid;
          if friend_id is not null and not exists (select 1 from public.friends f where f.user_id=owner_id and f.id=friend_id) then
            raise exception 'Friend unavailable' using errcode='42501';
          end if;
          insert into public.debts(id,user_id,borrower_name,original_amount_cents,balance_remaining_cents,created_at)
            values (debt_id,owner_id,loan->>'name',amount,remaining,now());
          if friend_id is not null then
            insert into public.friend_legacy_links(id,user_id,friend_id,debt_id) values (gen_random_uuid(),owner_id,friend_id,debt_id);
          end if;
        else
          if not coalesce(case
            when movement='loan-in' then expected>=amount and remaining=expected-amount
            when movement='loan-out' then expected<=-amount and remaining=expected+amount
            when original.classification='lent' then ledger.debt_id=debt_id and expected=amount and remaining=0
            when original.classification='loan-out' then ledger.debt_id=debt_id and expected<=0 and remaining=expected-amount
            else false end,false) then raise exception 'Repayment exceeds the outstanding loan'; end if;
          update public.debts d set balance_remaining_cents=remaining,settled_at=case when remaining=0 then now() end
            where d.user_id=owner_id and d.id=debt_id and d.balance_remaining_cents=expected;
          if not found then raise exception 'The outstanding loan changed' using errcode='40001'; end if;
        end if;
      else
        debt_id := null;
      end if;

      main_count := 0;
      other_count := 0;
      personal_count := 0;
      for row_data in select value from jsonb_array_elements(request->'postings') loop
        posting := jsonb_populate_record(null::public.transactions,row_data);
        if not coalesce(posting.id is not null and posting.type in ('expense','income','transfer_out','transfer_in')
          and posting.amount_cents between 1 and 999999999999 and posting.debt_id is not distinct from debt_id
          and length(posting.note) between 1 and 1600 and posting.note !~* '\m(otp|password|passcode|verification code|authentication code)\M'
          and (posting.category_id is null or posting.category_id=category)
          and (posting.account_id is null or exists (select 1 from public.accounts a where a.user_id=owner_id and a.id=posting.account_id)),false) then
          raise exception 'Invalid financial posting';
        end if;
        if posting.account_id=bank_account then
          main_count := main_count+1;
          if posting.amount_cents<>amount or (posting.type in ('income','transfer_in')) is distinct from (review_direction='incoming') then
            raise exception 'The ledger amount or direction differs from the reviewed bank movement';
          end if;
          if movement in ('unresolved','reversal') and share_id is null and
            not (movement='reversal' and original.classification='transfer') and
            (posting.category_id is not null or posting.note not like '%[reconcile:%') then
            raise exception 'A reversal or unresolved debit requires an adjustment';
          end if;
          ledger_id := coalesce(provisional_id,posting.id);
        elsif posting.account_id is null then
          personal_count := personal_count+1;
          debit_or_credit := 0;
          if share_id is not null then
            select coalesce(sum((a->>'amount')::bigint),0) into debit_or_credit from jsonb_array_elements(shared->'shares') a
              where a->>'person'='self';
          end if;
          if share_id is null or shared->>'kind'='settlement' or posting.amount_cents<>debit_or_credit
            or not (posting.type='expense' and shared->>'kind'='bill' and strpos(posting.note,'[shared-personal:' || share_id::text || ']')>0
              or posting.type='income' and shared->>'kind' in ('correction','refund') and strpos(posting.note,'[shared-refund:' || share_id::text || ']')>0)
          then raise exception 'The personal share differs from the allocation'; end if;
        else
          other_count := other_count+1;
          counterpart := posting;
          if posting.amount_cents<>amount or (posting.type='transfer_in')=(review_direction='incoming')
            or posting.type not in ('transfer_in','transfer_out') or posting.category_id is not null then
            raise exception 'The transfer legs do not reconcile';
          end if;
        end if;
        if provisional_id is not null and posting.account_id=bank_account then
          update public.transactions t set type=posting.type,occurred_at=occurred,category_id=posting.category_id,
            debt_id=posting.debt_id,note=posting.note where t.user_id=owner_id and t.id=provisional_id;
        else
          insert into public.transactions(id,user_id,amount_cents,type,occurred_at,account_id,category_id,debt_id,note,created_at)
            values (posting.id,owner_id,posting.amount_cents,posting.type,occurred,posting.account_id,posting.category_id,debt_id,posting.note,now());
        end if;
      end loop;
      if main_count<>1 or personal_count>1 or other_count is distinct from
        (case when movement='transfer' or movement='reversal' and original.classification='transfer' then 1 else 0 end)
      then raise exception 'The ledger plan did not reconcile'; end if;
      if share_id is not null then
        select coalesce(sum((a->>'amount')::bigint),0) into debit_or_credit from jsonb_array_elements(shared->'shares') a
          where a->>'person'='self';
        if personal_count is distinct from (case when shared->>'kind'<>'settlement' and debit_or_credit>0 then 1 else 0 end) then
          raise exception 'Missing personal share';
        end if;
      end if;
      if movement='transfer' or movement='reversal' and original.classification='transfer' then
        select substring(t.note from '\[transfer:([^]]+)\]') into split_group
          from public.transactions t where t.user_id=owner_id and t.id=ledger_id and t.type in ('transfer_in','transfer_out');
        if split_group is distinct from request_id::text or substring(counterpart.note from '\[transfer:([^]]+)\]') is distinct from split_group then
          raise exception 'The transfer legs need the same group';
        end if;
      end if;

      if movement='reversal' then
        if corrections is not null then
          if corrections<>original.posting_id or original.classification not in ('expense') or
            ledger.note like '%[stmt-batch:%' or exists (select 1 from public.transactions r where r.user_id=owner_id and
              strpos(coalesce(r.note,''),'[refund:' || original.posting_id::text || ']')>0) then
            raise exception 'Review linked records on the original payment first' using errcode='40001';
          end if;
          update public.transactions t set note=concat_ws(' ',t.note,'[reconcile:upi-reversed]')
            where t.user_id=owner_id and t.id=corrections;
        end if;
        update public.upi_payments p set payment_status='reversed', related_payment_id=payment.id, version=p.version+1
          where p.user_id=owner_id and p.id=original.id;
      end if;
    end if;

    update public.upi_payments p set review_status='confirmed', review_after=null, temporary_until=null, posting_id=ledger_id,
      ledger_group_id=share_id, classification=movement, party=coalesce(party_name,p.party), account_id=bank_account, category_id=category,
      booked_amount_cents=amount, reviewed_at=now(), confirmation_id=request_id, version=p.version+1,
      related_payment_id=coalesce(original.id,p.related_payment_id),
      payment_status=case when p.kind='payment' and p.payment_status in ('pending','unknown') and movement is distinct from 'unresolved'
        then 'successful' when movement='unresolved' then 'debited_unresolved' else p.payment_status end
      where p.user_id=owner_id and p.id=payment.id;
    if movement='transfer' and payment.reference is not null then
      update public.upi_payments p set review_status='confirmed', review_after=null, posting_id=counterpart.id, classification='transfer',
        account_id=counterpart.account_id, booked_amount_cents=amount, reviewed_at=now(), confirmation_id=request_id,
        related_payment_id=payment.id, version=p.version+1
      where p.user_id=owner_id and p.id<>payment.id and p.kind='payment'
        and p.direction<>review_direction and p.direction<>'unknown'
        and p.reference=payment.reference and p.amount_cents=amount and p.payment_status in ('successful','debited_unresolved')
        and p.review_status in ('unreviewed','later') and abs(extract(epoch from p.last_posted_at-payment.last_posted_at))<=172800;
    end if;
    reply := reply || jsonb_build_array(jsonb_build_object('id',payment.id,'status',outcome));
  end loop;
  return reply;
end;
$$;
revoke all on function public.confirm_upi_payments(uuid,jsonb) from public, anon;
grant execute on function public.confirm_upi_payments(uuid,jsonb) to authenticated;

commit;
