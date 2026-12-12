import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Bell, ChevronRight, Inbox, X } from 'lucide-react';
import { datedPosting } from '../lib/automation';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { ledgerTimezone, localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { paymentApps } from '../lib/native';
import { useOwnerStore } from '../lib/ownerPreferences';
import { friendLedger, saveFriend } from '../lib/planning/store';
import { powerSync } from '../lib/powersync/db';
import { memberAmount, refundShares, SELF } from '../lib/sharedMath';
import { isRefundablePosting, refreshLedger, type Posting } from '../lib/transactions';
import { captureAvailable, reviewedPayments, inboxAction, inboxKey, smartSuggestionsEnabled } from '../lib/upi/inbox';
import { useInboxSummary, useTrackingStatus } from '../lib/upi/presentation';
import { confirmPayments, paymentDuplicates, type PaymentReview } from '../lib/upi/confirm';
import { canBulkReview, classifications, inboxShares, optionsFor, paymentStatusLabels, type Classification, type InboxPayment } from '../lib/upi/model';
import { suggestPayment, type FriendLedger, type NamedRecord } from '../lib/upi/suggestions';
import './transaction-inbox.css';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const showAmount = (cents: number | null) => cents === null ? 'Amount needed' : inr.format(cents / 100);
const displayTime = new Intl.DateTimeFormat('en-IN', { timeZone: ledgerTimezone, dateStyle: 'medium', timeStyle: 'short' });
const timeOfDay = new Intl.DateTimeFormat('en-GB', { timeZone: ledgerTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const minorText = (amount: number | null) => amount === null ? '' : (amount / 100).toFixed(2);
const names = paymentApps as Record<string, string | undefined>;
const emptyLedger: FriendLedger = { friends: [], debts: [], activity: [], balances: [], debtRows: new Map(),
  split: { obligations: [], allocations: new Map(), unallocated: new Map(), reversed: new Set() } };
type Suggestion = ReturnType<typeof suggestPayment>;
type ReviewDraft = Omit<PaymentReview, 'classification'> & { classification: Classification | '' };

function initialReview(payment: InboxPayment, suggested: Suggestion): ReviewDraft {
  const detected = new Date(payment.last_posted_at);
  return {
    requestId: crypto.randomUUID(), classification: suggested.classification ?? '',
    direction: payment.direction === 'incoming' ? 'incoming' : 'outgoing',
    amount: minorText(payment.booked_amount_cents ?? payment.amount_cents), party: payment.party ?? '', account: suggested.account, otherAccount: '',
    category: suggested.category, date: payment.occurred_on ?? localDate(detected),
    time: payment.occurred_at ? timeOfDay.format(new Date(payment.occurred_at)) : '',
    note: '', friend: suggested.friend, debt: suggested.debt, original: '', shares: [], shareMode: 'equal',
    verified: false, distinct: false, existing: '',
  };
}

function RecordSelect({ label, value, onChange, rows, empty = 'Choose one' }: {
  label: string; value: string; onChange: (value: string) => void; rows: NamedRecord[]; empty?: string;
}) {
  return <label className="upi-field">
    <span>{label}</span>
    <select className="phase-field" aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{empty}</option>
      {rows.map(row => <option key={row.id} value={row.id}>{row.name || 'Unnamed'}</option>)}
    </select>
  </label>;
}

function PaymentSheet({ owner, payment, suggested, accounts, categories, ledger, postings, previous, onClose, onSaved }: {
  owner: string; payment: InboxPayment; suggested: Suggestion; accounts: NamedRecord[]; categories: NamedRecord[];
  ledger: FriendLedger; postings: Posting[]; previous: InboxPayment[]; onClose: () => void; onSaved: (text: string) => Promise<void>;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(() => initialReview(payment, suggested));
  const [friendName, setFriendName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [directionChosen, setDirectionChosen] = useState(payment.direction !== 'unknown');
  const amount = parseMinorUnits(draft.amount);
  const dateReady = !!draft.date && !!draft.time;
  const choices = directionChosen ? optionsFor(payment, draft.direction) : [];
  const classification = draft.classification;
  const canVerify = payment.payment_status === 'unknown' || payment.payment_status === 'pending' ||
    payment.payment_status === 'debited_unresolved' || payment.direction !== draft.direction || classification === 'unresolved' ||
    classification === 'reversal' && payment.kind === 'payment';
  const split = classification === 'split';
  const splitRefund = classification === 'split-refund';
  const settlement = classification === 'friend-in' || classification === 'friend-out';
  const lending = classification === 'lent' || classification === 'borrowed';
  const loan = classification === 'loan-in' || classification === 'loan-out';
  const reversal = classification === 'reversal';
  const sign = draft.direction === 'incoming' ? 1 : -1;
  const reversalCandidates = previous.filter(row => row.account_id === draft.account && row.posting_id && row.direction === 'outgoing' &&
    row.payment_status !== 'reversed' && row.booked_amount_cents === amount &&
    (!payment.related_payment_id || payment.related_payment_id === row.id));
  const originalPayment = reversalCandidates.find(row => row.id === (draft.original || payment.related_payment_id));
  const billSource = ledger.activity.find(row => row.id === (splitRefund ? draft.original : originalPayment?.ledger_group_id));
  const duplicates = useQuery({
    queryKey: ['transactions', 'upi-duplicates', owner, payment.id, draft.account, draft.direction, amount, draft.date, draft.time, draft.party],
    enabled: !!amount && !!draft.account && dateReady && directionChosen,
    queryFn: () => paymentDuplicates(owner, payment, draft.account, draft.direction, amount!, datedPosting(draft.date, draft.time), draft.party),
    staleTime: 0,
  });
  const matches = duplicates.data ?? [];
  const exact = matches.some(row => row.exact);
  const update = (patch: Partial<typeof draft>) => {
    setDraft(value => ({ ...value, ...patch }));
    setError('');
  };

  async function act(action: 'later' | 'dismiss') {
    setBusy(true);
    setError('');
    try {
      await inboxAction(owner, action, payment);
      await onSaved(action === 'later' ? 'Payment snoozed for a day.' : 'Payment ignored.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the payment.');
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!classification || !directionChosen) throw new Error('Choose a payment direction and classification.');
      if (!draft.existing && matches.length && (exact || !draft.distinct)) throw new Error('Review the possible duplicates first.');
      const result = await confirmPayments(owner, [{ payment, draft: { ...draft, classification, originalPayment } }]);
      await onSaved(result[0]?.status === 'linked' ? 'Linked to the existing ledger entry.' :
        result[0]?.status === 'already_confirmed' ? 'This payment was already confirmed.' : 'Payment confirmed. Ledger sync will update the balances.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm this payment.');
      void client.invalidateQueries({ queryKey: inboxKey });
    } finally {
      setBusy(false);
    }
  }

  async function addFriend() {
    setBusy(true);
    setError('');
    try {
      const id = crypto.randomUUID();
      const savedFriend = await saveFriend(owner, id, friendName, true);
      setFriendName('');
      if (split) {
        if (!draft.shares.some(row => row.person === savedFriend.id)) update({ shares: [...draft.shares, { person: savedFriend.id, value: '' }] });
      } else update({ friend: savedFriend.id });
      await client.invalidateQueries({ queryKey: ['upi-review', owner] });
      await client.invalidateQueries({ queryKey: ['planning'] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add this friend.');
    } finally {
      setBusy(false);
    }
  }

  let personal: number | null = null;
  let splitProblem = '';
  if (split && amount && draft.shares.length) {
    try { personal = memberAmount(inboxShares(amount, draft.shares, draft.shareMode), SELF); }
    catch (cause) { splitProblem = cause instanceof Error ? cause.message : 'Check friend shares.'; }
  }
  let refundAllocation: ReturnType<typeof refundShares> | undefined;
  if (amount && billSource) {
    try {
      refundAllocation = refundShares(billSource.entry,
        ledger.activity.filter(row => row.entry.source === billSource.id).map(row => row.entry), amount);
    } catch (cause) {
      splitProblem = cause instanceof Error ? cause.message : 'Check the remaining refund amount.';
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="phase-overlay" />
      <Dialog.Content className="p-sheet upi-sheet">
        <header className="phase-between">
          <Dialog.Title>{payment.sms_method ? 'Review bank transaction' : 'Review UPI payment'}</Dialog.Title>
          <Dialog.Close className="phase-icon-button" aria-label="Close review" disabled={busy}><X size={19} /></Dialog.Close>
        </header>
        <Dialog.Description className="phase-muted">{paymentStatusLabels[payment.payment_status]} · {payment.sources.map(source => names[source] ?? 'Android').join(', ')}</Dialog.Description>
        {payment.posting_id && payment.classification === 'unresolved' && <p className="phase-muted">
          The debit is already recorded. Confirming updates its classification and keeps the original bank movement.
        </p>}
        <form onSubmit={submit} className="grid gap-3">
          <fieldset disabled={busy} className="grid gap-3">
            <RecordSelect label="Direction" value={directionChosen ? draft.direction : ''} onChange={value => {
              setDirectionChosen(!!value);
              update({ direction: value === 'incoming' ? 'incoming' : 'outgoing', classification: '',
                original: '', existing: '', distinct: false, verified: false });
            }} rows={[{ id: 'outgoing', name: 'Outgoing' }, { id: 'incoming', name: 'Incoming' }]} />
            <label className="upi-field"><span>Amount (INR)</span>
              <input className="phase-field" inputMode="decimal" value={draft.amount} onChange={event => update({ amount: event.target.value, existing: '', distinct: false })} />
            </label>
            <label className="upi-field"><span>Merchant or counterparty</span>
              <input className="phase-field" maxLength={70} value={draft.party} onChange={event => update({ party: event.target.value })} />
            </label>
            <div className="phase-two">
              <label className="upi-field"><span>Payment date</span><input className="phase-field" type="date" value={draft.date} max={localDate()}
                onChange={event => update({ date: event.target.value, existing: '', distinct: false })} /></label>
              <label className="upi-field"><span>Payment time (IST)</span><input className="phase-field" type="time" value={draft.time}
                onChange={event => update({ time: event.target.value, existing: '', distinct: false })} /></label>
            </div>
            {!payment.occurred_at && <button type="button" className="phase-link self-start" onClick={() => {
              const detected = new Date(payment.last_posted_at);
              update({ date: localDate(detected), time: timeOfDay.format(detected), existing: '', distinct: false });
            }}>Use notification date and time</button>}
            <RecordSelect label={classification === 'transfer' ? (sign > 0 ? 'Destination account' : 'Source account') : 'Account'}
              value={draft.account} rows={accounts} onChange={account => update({ account, original: '', existing: '', distinct: false })} />
            {!!payment.account_suffix && <p className="phase-muted">Detected account ending {payment.account_suffix}</p>}
            {suggested.reason && <p className="phase-muted">{suggested.reason}</p>}
            <RecordSelect label="Classification" value={classification} rows={choices.map(id => ({ id, name: classifications[id] }))}
              onChange={value => update({ classification: value as ReviewDraft['classification'], original: '', verified: false })} />
            {['expense', 'income', 'cashback', 'split'].includes(classification) && <RecordSelect label="Category" rows={categories}
              value={draft.category} empty="Uncategorized" onChange={category => update({ category })} />}
            {classification === 'transfer' && <RecordSelect label={sign > 0 ? 'Source account' : 'Destination account'}
              rows={accounts.filter(row => row.id !== draft.account)} value={draft.otherAccount} onChange={otherAccount => update({ otherAccount })} />}
            {settlement && <RecordSelect label="Outstanding settlement" value={draft.friend} onChange={friend => update({ friend })}
              rows={ledger.balances.filter(row => !row.id.startsWith('legacy:') && sign * row.shared > 0)
                .map(row => ({ id: row.id, name: row.person + ' · ' + showAmount(Math.abs(row.shared)) }))} />}
            {lending && <RecordSelect label="Friend" value={draft.friend} rows={ledger.friends} onChange={friend => update({ friend })}
              empty="Use the entered counterparty" />}
            {loan && <RecordSelect label="Outstanding loan" value={draft.debt} onChange={debt => update({ debt })}
              rows={ledger.debts.filter(row => !row.settled_at && sign * row.balance_remaining_cents > 0)
                .map(row => ({ id: row.id, name: row.borrower_name + ' · ' + showAmount(Math.abs(row.balance_remaining_cents)) }))} />}
            {split && <>
              <RecordSelect label="Splitting mode" value={draft.shareMode}
                rows={[{ id: 'equal', name: 'Equal split' }, { id: 'individual', name: 'Individual shares' }]}
                onChange={mode => update({ shareMode: mode === 'individual' ? 'individual' : 'equal' })} />
              <RecordSelect label="Add an existing friend" value="" rows={ledger.friends.filter(row => draft.shares.every(share => share.person !== row.id))}
                onChange={id => { if (id) update({ shares: [...draft.shares, { person: id, value: '' }] }); }} />
              {draft.shares.map(share => {
                const name = ledger.friends.find(row => row.id === share.person)?.name ?? 'New friend';
                return <div key={share.person} className="phase-between upi-share">
                  {draft.shareMode === 'individual' ? <label className="upi-field phase-grow">
                    <span>{name} share (INR)</span>
                    <input className="phase-field" inputMode="decimal" value={share.value} onChange={event => update({ shares: draft.shares.map(row =>
                      row.person === share.person ? { ...row, value: event.target.value } : row) })} />
                  </label> : <span>{name}</span>}
                  <button type="button" className="phase-link" aria-label={'Remove ' + name} onClick={() => update({
                    shares: draft.shares.filter(row => row.person !== share.person),
                  })}>Remove</button>
                </div>;
              })}
              {personal !== null && amount !== null && <p className="phase-muted">
                Bank debit {showAmount(amount)} · Your expense {showAmount(personal)} · Friends owe {showAmount(amount - personal)}
              </p>}
            </>}
            {(split || lending) && <div className="phase-between upi-share">
              <label className="upi-field phase-grow"><span>New friend name</span>
                <input className="phase-field" value={friendName} maxLength={80} onChange={event => setFriendName(event.target.value)} /></label>
              <button type="button" className="phase-chip" disabled={!friendName.trim()} onClick={() => void addFriend()}>Add friend</button>
            </div>}
            {classification === 'refund' && <RecordSelect label="Original expense" value={draft.original} onChange={original => update({ original })}
              rows={postings.filter(row => row.account_id === draft.account && isRefundablePosting(row)).map(row =>
                ({ id: row.id, name: (readNote(row.note).text || 'Expense') + ' · ' + showAmount(row.amount_cents) + ' · ' + localDate(new Date(row.occurred_at)) }))} />}
            {splitRefund && <RecordSelect label="Original split expense" value={draft.original} onChange={original => update({ original })}
              rows={ledger.activity.filter(row => row.entry.kind === 'bill' && row.entry.account === draft.account).map(row =>
                ({ id: row.id, name: row.entry.title + ' · ' + showAmount(row.entry.amount) }))} />}
            {reversal && <RecordSelect label="Original confirmed debit" value={originalPayment?.id ?? ''}
              onChange={original => update({ original })} rows={reversalCandidates.map(row =>
                ({ id: row.id, name: (row.party || 'UPI debit') + ' · ' + showAmount(row.booked_amount_cents) }))} />}
            {refundAllocation && <div className="phase-card grid gap-2">
              <p>Personal expense decreases by {showAmount(memberAmount(refundAllocation.shares, SELF))}.</p>
              {refundAllocation.ownerDelta.filter(row => row.amount !== 0).map(row => {
                const friend = ledger.balances.find(value => value.id === row.person);
                const net = (friend?.outstanding ?? 0) + row.amount;
                return <p className="phase-muted" key={row.person}>{friend?.person ?? 'Friend'} after refund · {net === 0 ? 'settled' :
                  net > 0 ? 'owes you ' + showAmount(net) : 'you owe ' + showAmount(-net)}</p>;
              })}
            </div>}
            {splitProblem && <p className="phase-negative">{splitProblem}</p>}
            {canVerify && <label className="flex gap-2">
              <input type="checkbox" checked={draft.verified} onChange={event => update({ verified: event.target.checked })} />
              {classification === 'unresolved' ? 'I verified that my bank deducted this amount.' : 'I verified this movement and its direction in my bank or payment app.'}
            </label>}
            <label className="upi-field"><span>Note</span>
              <input className="phase-field" maxLength={480} value={draft.note} onChange={event => update({ note: event.target.value })} /></label>
            {matches.length > 0 && <div className="phase-card grid gap-2">
              <p className="phase-negative">{exact ? 'Matching transaction reference in the ledger' : 'Possible duplicate in the ledger'}</p>
              {!reversal && <RecordSelect label="Link to an existing entry" value={draft.existing}
                onChange={existing => update({ existing, distinct: false })}
                rows={matches.filter(row => !exact || row.exact).map(row =>
                  ({ id: row.id, name: (row.text || 'Ledger entry') + ' · ' + displayTime.format(new Date(row.date)) }))}
                empty="Choose a ledger entry" />}
              {!exact && !draft.existing && <label className="flex gap-2">
                <input type="checkbox" checked={draft.distinct} onChange={event => update({ distinct: event.target.checked })} />
                I checked the ledger and this is a separate movement.
              </label>}
            </div>}
          </fieldset>
          {error && <p className="phase-negative" role="alert">{error}</p>}
          <div className="upi-actions">
            <button className="phase-save" type="submit" disabled={busy || !classification || !draft.account || !dateReady ||
              !amount || !!splitProblem || canVerify && !draft.verified}>{busy ? 'Saving…' : draft.existing ? 'Link entry' : 'Confirm payment'}</button>
            <button className="phase-chip" type="button" disabled={busy} onClick={() => void act('later')}>Review later</button>
            <button className="phase-chip" type="button" disabled={busy} onClick={() => void act('dismiss')}>Ignore</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

const views = [['pending', 'Pending'], ['confirmed', 'Confirmed'], ['ignored', 'Ignored']] as const;
const displayDay = new Intl.DateTimeFormat('en-IN', { timeZone: ledgerTimezone, dateStyle: 'medium' });

function PaymentIdentity({ party, source, direction, amount }: { party: string; source: string; direction: InboxPayment['direction']; amount: number | null }) {
  const incoming = direction === 'incoming';
  const outgoing = direction === 'outgoing';
  const Icon = incoming ? ArrowDownLeft : outgoing ? ArrowUpRight : Bell;
  return <>
    <span className={incoming ? 'inbox-payment-icon phase-positive' : 'inbox-payment-icon'}><Icon size={18} aria-hidden="true" /></span>
    <div className="inbox-name"><strong title={party}>{party}</strong><p className="phase-muted">{source}</p></div>
    <div className="inbox-amount">
      <strong className={incoming ? 'phase-money phase-positive' : 'phase-money'}>{amount !== null && (incoming ? '+' : outgoing ? '−' : '')}{showAmount(amount)}</strong>
      <small>{incoming ? 'Incoming' : outgoing ? 'Outgoing' : 'Direction unknown'}</small>
    </div>
  </>;
}

export default function TransactionInbox() {
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const { inbox, synced: rows, local, count } = useInboxSummary();
  const { tracking: capture, status } = useTrackingStatus();
  const [view, setView] = useState<typeof views[number][0]>('pending');
  const accounts = useAccounts(true).data ?? [];
  const categories = useCategories().data ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [asOf, setAsOf] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setAsOf(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const prior = useQuery({ queryKey: [...inboxKey, 'confirmed', owner], queryFn: () => reviewedPayments(owner), refetchOnWindowFocus: 'always' });
  const ignored = useQuery({
    queryKey: [...inboxKey, 'ignored', owner], queryFn: () => reviewedPayments(owner, 'dismissed'),
    enabled: view === 'ignored', refetchOnWindowFocus: 'always', refetchOnMount: 'always',
  });
  const data = useQuery({
    queryKey: ['upi-review', owner],
    queryFn: async () => ({
      ledger: await friendLedger(powerSync, owner),
      postings: await powerSync.getAll<Posting>('SELECT * FROM transactions WHERE user_id=? ORDER BY occurred_at DESC', [owner]),
    }),
  });
  const ledger = data.data?.ledger ?? emptyLedger;
  const suggest = (payment: InboxPayment) => suggestPayment(payment, {
    owner, accounts, categories, ledger, confirmed: prior.data ?? [], mappings: capture.data?.accounts ?? {},
    enabled: captureAvailable ? capture.data?.suggestions ?? false : smartSuggestionsEnabled(owner),
  });
  const current = rows.find(row => row.id === selected);
  const bulk = rows.filter(row => canBulkReview(row) && row.occurred_at && suggest(row).simple);
  const eligible = new Set(bulk.map(row => row.id));
  const selectedBulk = bulk.filter(row => chosen.includes(row.id));

  async function saved(text: string) {
    setNotice(text);
    setSelected(null);
    await Promise.all([client.invalidateQueries({ queryKey: inboxKey }), client.invalidateQueries({ queryKey: ['upi-review'] }), refreshLedger(client)]);
  }

  async function confirmSelection(payments: InboxPayment[]) {
    setBusy(true);
    setFailure('');
    try {
      const pairs = await Promise.all(payments.map(async payment => {
        const prediction = suggest(payment);
        const draft = initialReview(payment, prediction);
        if (!draft.classification) throw new Error('Review the classification for this payment.');
        const duplicates = await paymentDuplicates(owner, payment, draft.account, draft.direction, payment.amount_cents!,
          datedPosting(draft.date, draft.time), draft.party);
        if (duplicates.length) throw new Error('A selected payment may already be recorded. Review it individually.');
        return { payment, draft: { ...draft, classification: draft.classification } };
      }));
      const result = await confirmPayments(owner, pairs);
      setChosen(ids => ids.filter(id => !payments.some(row => row.id === id)));
      await saved(payments.length > 1 ? 'Selected payments confirmed.' :
        result[0]?.status === 'already_confirmed' ? 'This payment was already confirmed.' : 'Payment confirmed. Ledger sync will update the balances.');
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Could not confirm the selection.');
    } finally {
      setBusy(false);
    }
  }


  const history = view === 'confirmed' ? prior : ignored;
  const showing = view === 'pending' ? rows : history.data ?? [];
  const byDay = new Map<string, InboxPayment[]>();
  for (const row of showing) {
    const day = row.occurred_on ?? localDate(new Date(row.occurred_at ?? row.last_posted_at));
    const items = byDay.get(day) ?? [];
    items.push(row);
    byDay.set(day, items);
  }

  return <div className="phase-page inbox-page">
    <header className="phase-header">
      <Link to="/" className="phase-icon-button" aria-label="Back to Home"><ArrowLeft size={20} aria-hidden="true" /></Link>
      <div className="phase-grow"><h1>Transaction Inbox</h1></div>
      <Link to="/accounts/tracking" className="phase-icon-button" aria-label="SMS Synchronization settings"><Bell size={19} aria-hidden="true" /></Link>
    </header>
    <Link to="/accounts/tracking" className="inbox-tracking">
      <span className={status.active ? 'inbox-dot active' : 'inbox-dot'} aria-hidden="true" />{status.label}
      <ChevronRight size={15} aria-hidden="true" />
    </Link>
    {!inbox.isPending && !inbox.isError && <dl className="phase-card inbox-summary" aria-label="Pending payments">
      <div><dt>Total pending</dt><dd>{count}</dd></div>
      <div><dt>Ready to confirm</dt><dd>{bulk.length}</dd></div>
      <div><dt>Needs review</dt><dd>{rows.length - bulk.length}</dd></div>
    </dl>}
    <div className="inbox-views" role="group" aria-label="Inbox view">
      {views.map(([value, label]) => <button type="button" className="phase-chip" key={value}
        aria-pressed={view === value} onClick={() => setView(value)}>{label}</button>)}
    </div>

    {notice && <p role="status" className="phase-card">{notice}</p>}
    {failure && <p role="alert" className="phase-card phase-negative">{failure}</p>}
    {view === 'pending' && <>
      {inbox.isError && <p className="phase-card" role="status">Inbox sync is unavailable. <button className="phase-link" onClick={() => void inbox.refetch()}>Retry</button></p>}
      {inbox.isPending && <p className="phase-card phase-muted" role="status">Loading payments…</p>}
      {!inbox.isPending && !inbox.isError && count === 0 && <div className="phase-card inbox-empty">
        <Inbox size={25} aria-hidden="true" />
        <h2>No pending transactions</h2>
        <p className="phase-muted">{captureAvailable && !status.active ? status.description : 'Detected payments will appear here for review before they enter your ledger.'}</p>
        {captureAvailable && !status.active && <Link className="phase-chip" to="/accounts/tracking">Open SMS Synchronization</Link>}
      </div>}
      {bulk.length > 0 && <div className="phase-card inbox-bulk">
        <div><h2>Confirm in bulk</h2><p className="phase-muted">{bulk.length} eligible · {selectedBulk.length} selected</p></div>
        <div className="upi-actions">
          <button type="button" className="phase-chip" disabled={busy} onClick={() => setChosen(selectedBulk.length ? [] : bulk.slice(0, 30).map(row => row.id))}>
            {selectedBulk.length ? 'Clear selection' : bulk.length > 30 ? 'Select first 30' : 'Select ready'}
          </button>
          {selectedBulk.length > 0 && <button type="button" className="phase-save" disabled={busy || selectedBulk.length > 30}
            onClick={() => void confirmSelection(selectedBulk)}>Confirm {selectedBulk.length} selected</button>}
        </div>
        {selectedBulk.length > 30 && <p className="phase-muted">Select up to 30 payments per confirmation.</p>}
      </div>}
      {local.length > 0 && <section className="inbox-day" aria-label="Waiting for sync">
        <h2>{local.length} waiting for sync</h2>
        {local.map(row => <div className="phase-card inbox-payment-line" key={row.id}>
          <PaymentIdentity party={row.party ?? 'Detected payment'} source={names[row.source] ?? 'Android'}
            direction={row.direction} amount={row.amount_cents} />
        </div>)}
      </section>}
    </>}
    {view !== 'pending' && (history.isPending ? <p className="phase-card phase-muted" role="status">Loading payments…</p>
      : history.isError ? <p className="phase-card" role="status">Could not load these payments. <button className="phase-link" onClick={() => void history.refetch()}>Retry</button></p>
      : !showing.length && <div className="phase-card inbox-empty"><Inbox size={25} aria-hidden="true" />
        <h2>No {view} transactions</h2><p className="phase-muted">Payments you {view === 'confirmed' ? 'confirm' : 'ignore'} will appear here.</p>
      </div>)}

    {[...byDay].sort(([a], [b]) => b.localeCompare(a)).map(([day, payments]) => <section className="inbox-day" key={day}>
      <h2><time dateTime={day}>{displayDay.format(new Date(day + 'T12:00:00+05:30'))}</time></h2>
      {payments.map(row => {
        const pending = view === 'pending';
        const prediction = pending ? suggest(row) : null;
        const simple = eligible.has(row.id);
        const accountName = accounts.find(item => item.id === (prediction?.account || row.account_id))?.name;
        const categoryName = categories.find(item => item.id === (prediction?.category || row.category_id))?.name;
        const held = row.review_after && Date.parse(row.review_after) > asOf;
        const when = row.occurred_at ? timeOfDay.format(new Date(row.occurred_at))
          : 'Detected ' + timeOfDay.format(new Date(row.last_posted_at));
        return <article className="phase-card upi-payment" key={row.id}>
          <div className="inbox-payment-line">
            <PaymentIdentity party={row.party ?? 'Detected payment'} source={row.sources.map(source => names[source] ?? 'Android').join(', ')}
              direction={row.direction} amount={row.booked_amount_cents ?? row.amount_cents} />
          </div>
          <div className="inbox-payment-meta">
            <span>{when}</span>
            <span className={simple && pending ? 'phase-positive' : ''}>{pending ? held ? 'Snoozed' : simple ? 'Ready to confirm' : 'Needs review' : view === 'confirmed' ? 'Confirmed' : 'Ignored'}</span>
          </div>
          {(accountName || categoryName || prediction?.classification) && <p className="phase-muted inbox-details">
            {[accountName, categoryName ?? (prediction?.classification ? classifications[prediction.classification] : '')].filter(Boolean).join(' · ')}
          </p>}
          {pending && <details className="inbox-evidence">
            <summary>Detection details</summary>
            <p className="phase-muted">{paymentStatusLabels[row.payment_status]}{row.kind === 'reversal' ? ' · Reconciliation' : ''}</p>
            <p className="phase-muted">{row.sms_method ? 'SMS received' : 'Detection time'} {displayTime.format(new Date(row.last_posted_at))}</p>
            {row.account_suffix && <p className="phase-muted">Detected account ending {row.account_suffix}</p>}
          </details>}
          {pending && <div className="upi-actions">
            <button type="button" className="phase-chip" disabled={busy} onClick={() => { setNotice(''); setFailure(''); setSelected(row.id); }}>{simple ? 'Edit' : 'Review'}</button>
            {simple && <>
              <button type="button" className="phase-chip inbox-confirm" disabled={busy} onClick={() => void confirmSelection([row])}>Confirm</button>
              <label className="inbox-select"><input type="checkbox" checked={chosen.includes(row.id)} disabled={busy}
                onChange={event => setChosen(ids => event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} /> Select</label>
            </>}
          </div>}
        </article>;
      })}
    </section>)}
    {current && <PaymentSheet key={current.id + ':' + current.version} owner={owner} payment={current} suggested={suggest(current)} accounts={accounts}
      categories={categories} ledger={ledger} postings={data.data?.postings ?? []}
      previous={[...(prior.data ?? []), ...rows.filter(row => row.posting_id && !prior.data?.some(old => old.id === row.id))]}
      onSaved={saved} onClose={() => setSelected(null)} />}
  </div>;
}
