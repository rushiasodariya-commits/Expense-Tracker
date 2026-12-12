import type { Transaction } from '@powersync/web';
import { containsVerification, datedPosting, normalizeMerchant, paymentToken } from '../automation';
import { localDate, parseMinorUnits, readNote, writeNote } from '../ledger';
import { powerSync } from '../powersync/db';
import { settlementEntry, sharedActivity, sharedPostings, type LegacyDebt } from '../planning/store';
import { SELF, assertSharedEntry, refundShares, type SharedEntry, type SharedRow } from '../sharedMath';
import { sanitizeStatementName, statementDirection } from '../statements/accounting';
import { resolveRefundSource, validatePostingReferences, type Posting } from '../transactions';
import { supabase } from '../supabase/client';
import { inboxSession } from './inbox';
import { classifications, inboxShares, optionsFor, type Classification, type InboxPayment } from './model';

type Direction = 'incoming' | 'outgoing';
type DuplicateCandidate = { id: string; text: string; date: string; exact: boolean; sameParty: boolean };
export type PaymentReview = {
  requestId: string;
  classification: Classification;
  direction: Direction;
  amount: string;
  party: string;
  account: string;
  otherAccount: string;
  category: string;
  date: string;
  time: string;
  note: string;
  friend: string;
  debt: string;
  original: string;
  originalPayment?: InboxPayment;
  shares: { person: string; value: string }[];
  shareMode: 'equal' | 'individual';
  verified: boolean;
  distinct: boolean;
  existing: string;
};

type DebtChange = {
  id: string;
  expected?: number;
  remaining: number;
  name?: string;
  friend_id?: string;
};
type Confirmation = {
  payment_id: string;
  request_id: string;
  version: number;
  direction: Direction;
  classification: Classification;
  amount_cents: number;
  account_id: string;
  category_id: string | null;
  occurred_at: string;
  party: string | null;
  verified: boolean;
  distinct: boolean;
  existing_id: string | null;
  source_payment_id: string | null;
  neutralize_id: string | null;
  shared_id: string | null;
  shared_payload: string | null;
  shared_version: string | null;
  debt_change: DebtChange | null;
  postings: Posting[];
};

async function tokens(owner: string, flow: Direction, reference?: string | null) {
  if (!reference) return [];
  const types = flow === 'outgoing' ? ['expense'] : ['income', 'refund'];
  return Promise.all(types.map(type => paymentToken(owner, type, reference)));
}

export async function paymentDuplicates(owner: string, payment: InboxPayment, account: string,
  flow: Direction, amount: number, date: string, party: string) {
  const refs = await tokens(owner, flow, payment.reference);
  const rows = await powerSync.getAll<Posting>(
    'SELECT * FROM transactions WHERE user_id=? AND account_id=? AND amount_cents=? AND abs(julianday(occurred_at)-julianday(?))<=31',
    [owner, account, amount, date]);
  return rows.flatMap<DuplicateCandidate>(row => {
    if (row.id === payment.posting_id && payment.classification === 'unresolved') return [];
    if (statementDirection(row.type) !== (flow === 'incoming' ? 'credit' : 'debit')) return [];
    const { fields, text } = readNote(row.note);
    const exact = refs.some(token => fields['payment-ref']?.includes(token) || fields['stmt-token']?.includes(token));
    if (exact) return [{ id: row.id, text, date: row.occurred_at, exact, sameParty: true }];
    const different = refs.length && (fields['payment-ref']?.length || fields['stmt-token']?.length);
    const close = Math.abs(Date.parse(row.occurred_at) - Date.parse(date)) <= 36 * 3600_000;
    const sameParty = !!party && normalizeMerchant(fields.merchant?.[0] || text) === normalizeMerchant(party);
    return different || !close ? [] : [{ id: row.id, text, date: row.occurred_at, exact, sameParty }];
  }).sort((a, b) => Number(b.exact) - Number(a.exact) || Number(b.sameParty) - Number(a.sameParty));
}

async function sharedVersion(rows: SharedRow[]) {
  const text = [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(row => row.id + ':' + row.payload).join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), item => item.toString(16).padStart(2, '0')).join('');
}

async function buildConfirmation(tx: Transaction, owner: string, payment: InboxPayment, draft: PaymentReview): Promise<Confirmation> {
  const { classification, direction, account } = draft;
  const enteredAmount = parseMinorUnits(draft.amount.trim());
  if (!enteredAmount || !account || !optionsFor(payment, direction).includes(classification)) {
    throw new Error('Enter a valid amount, account and classification.');
  }
  const amount: number = enteredAmount;
  const needsVerification = payment.payment_status === 'pending' || payment.payment_status === 'unknown' ||
    payment.payment_status === 'debited_unresolved' || payment.direction !== direction || classification === 'unresolved' ||
    classification === 'reversal' && payment.kind === 'payment';
  if (needsVerification && !draft.verified) throw new Error('Verify the bank movement before confirming.');
  const occurredAt = datedPosting(draft.date, draft.time);
  if (draft.date > localDate()) throw new Error('Choose a payment date through today.');
  if (containsVerification([draft.party, draft.note].join(' '))) throw new Error('Remove authentication details from the payment.');
  const party = sanitizeStatementName(draft.party).slice(0, 70);
  const title = draft.note.trim().slice(0, 480) || party || classifications[classification];
  const category = draft.category || null;
  const method = payment.sms_method && payment.sms_method !== 'upi' ? payment.sms_method : 'UPI';
  const fields: Record<string, string[]> = { method: [method], merchant: [party] };
  if (payment.sms_method) fields['sms-import'] = ['1'];
  const confirmedType = direction === 'outgoing' ? 'expense' : classification.includes('refund') ? 'refund' : 'income';
  if (payment.reference && (payment.kind !== 'reversal' || payment.reference !== payment.original_reference)) {
    fields['payment-ref'] = [await paymentToken(owner, confirmedType, payment.reference)];
  }
  const base: Posting = {
    id: draft.requestId, user_id: owner, account_id: account, amount_cents: amount,
    type: direction === 'incoming' ? 'income' : 'expense', note: writeNote(title, fields),
    category_id: category, debt_id: null, occurred_at: occurredAt, created_at: new Date().toISOString(),
  };
  await validatePostingReferences(tx, base);
  const plan: Confirmation = {
    payment_id: payment.id, request_id: draft.requestId, version: payment.version, direction, classification,
    account_id: account, category_id: category, amount_cents: amount, occurred_at: occurredAt, party: party || null,
    verified: draft.verified, distinct: draft.distinct, existing_id: draft.existing || null,
    source_payment_id: null, neutralize_id: null, shared_id: null, shared_payload: null, shared_version: null,
    debt_change: null, postings: [],
  };
  if (draft.existing) return plan;

  async function addShared(entry: SharedEntry, history?: SharedRow[]) {
    assertSharedEntry(entry);
    plan.shared_id = draft.requestId;
    plan.shared_payload = JSON.stringify(entry);
    plan.shared_version = history ? await sharedVersion(history) : null;
    plan.category_id = entry.category;
    plan.postings = await sharedPostings(owner, draft.requestId, occurredAt, entry);
    plan.postings = plan.postings.map(row => {
      const note = readNote(row.note);
      return row.account_id ? { ...row, note: writeNote(note.text, { ...note.fields, ...fields }) } : row;
    });
  }

  async function addSplitRefund(sourceId: string, reversal: boolean) {
    const history = await sharedActivity(tx, owner);
    const source = history.find(row => row.id === sourceId && row.entry.kind === 'bill');
    if (!source || source.entry.account !== account || draft.date < localDate(new Date(source.occurred_at))) {
      throw new Error('Choose the original bill paid from this account.');
    }
    const children = history.filter(row => row.entry.source === source.id).map(row => row.entry);
    const shares = refundShares(source.entry, children, amount);
    await addShared({ ...source.entry, ...shares, source: source.id, amount, title,
      kind: reversal ? 'correction' : 'refund' }, history);
  }

  switch (classification) {
    case 'expense':
    case 'income':
    case 'cashback':
      plan.postings = [base];
      break;
    case 'split': {
      const shares = inboxShares(amount, draft.shares, draft.shareMode);
      await addShared({ kind: 'bill', title, amount, paid: [{ person: SELF, amount }], shares,
        account, category, event: null });
      break;
    }
    case 'friend-in':
    case 'friend-out': {
      if (!draft.friend) throw new Error('Choose an outstanding friend balance.');
      const history = await sharedActivity(tx, owner);
      await addShared(settlementEntry(history, { friend: draft.friend, amount, account, day: draft.date, event: null,
        direction: direction === 'incoming' ? 1 : -1 }), history);
      break;
    }
    case 'lent':
    case 'borrowed': {
      const friend = draft.friend && await tx.getOptional<{ name: string }>('SELECT name FROM friends WHERE user_id=? AND id=?', [owner, draft.friend]);
      const name = (friend ? friend.name : party).trim();
      if (!name || name.length > 80) throw new Error('Choose a friend or enter the borrower’s name.');
      const debt = crypto.randomUUID();
      plan.debt_change = { id: debt, remaining: classification === 'lent' ? amount : -amount, name, friend_id: draft.friend || undefined };
      plan.postings = [{ ...base, debt_id: debt, category_id: null }];
      break;
    }
    case 'loan-in':
    case 'loan-out': {
      const debt = await tx.getOptional<LegacyDebt>('SELECT * FROM debts WHERE user_id=? AND id=? AND settled_at IS NULL', [owner, draft.debt]);
      const expected = debt?.balance_remaining_cents ?? 0;
      const sign = direction === 'incoming' ? 1 : -1;
      if (!debt || Math.sign(expected) !== sign || amount > Math.abs(expected)) throw new Error('Repayment exceeds the selected outstanding loan.');
      plan.debt_change = { id: debt.id, expected, remaining: expected - sign * amount };
      plan.postings = [{ ...base, debt_id: debt.id, category_id: null, note: writeNote(title,
        { ...fields, ...(direction === 'outgoing' ? { 'payable-repayment': [debt.id] } : {}) }) }];
      break;
    }
    case 'transfer': {
      if (!draft.otherAccount || draft.otherAccount === account) throw new Error('Choose two different accounts.');
      const group = { transfer: [draft.requestId], method: ['UPI'] };
      const counterpartRef = payment.reference ? await paymentToken(owner, direction === 'incoming' ? 'expense' : 'income', payment.reference) : '';
      const counterpart: Posting = { ...base, id: crypto.randomUUID(), account_id: draft.otherAccount,
        type: direction === 'incoming' ? 'transfer_out' : 'transfer_in', category_id: null,
        note: writeNote(title, { ...group, 'payment-ref': [counterpartRef] }) };
      await validatePostingReferences(tx, counterpart);
      plan.postings = [{ ...base, type: direction === 'incoming' ? 'transfer_in' : 'transfer_out', category_id: null,
        note: writeNote(title, { ...fields, ...group }) }, counterpart];
      break;
    }
    case 'refund': {
      const source = await resolveRefundSource(tx, owner, draft.original, amount, occurredAt, account);
      plan.category_id = source.category_id;
      plan.postings = [{ ...base, category_id: source.category_id, note: writeNote(title, { ...fields, refund: [source.id] }) }];
      break;
    }
    case 'split-refund':
      await addSplitRefund(draft.original, false);
      break;
    case 'unresolved':
      plan.postings = [{ ...base, category_id: null, note: writeNote(title, { ...fields, reconcile: ['unresolved UPI debit'] }) }];
      break;
    case 'reversal': {
      const original = draft.originalPayment;
      if (!original?.posting_id || original.account_id !== account || original.booked_amount_cents !== amount ||
        original.direction !== 'outgoing' || original.payment_status === 'reversed') throw new Error('Choose the matching original debit.');
      plan.source_payment_id = original.id;
      if (original.classification === 'split' && original.ledger_group_id) {
        await addSplitRefund(original.ledger_group_id, true);
        break;
      }
      const posting = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE user_id=? AND id=?', [owner, original.posting_id]);
      if (!posting || posting.amount_cents !== amount || posting.account_id !== account || draft.date < localDate(new Date(posting.occurred_at))) {
        throw new Error('The original ledger entry changed. Review it before reconciling.');
      }
      const metadata = readNote(posting.note).fields;
      if (original.classification === 'friend-out' && original.ledger_group_id) {
        const history = await sharedActivity(tx, owner);
        const entry = history.find(row => row.id === original.ledger_group_id)?.entry;
        if (entry?.kind !== 'settlement' || entry.source) throw new Error('The original settlement is unavailable.');
        await addShared({ ...entry, source: original.ledger_group_id, title, shares: entry.paid, paid: entry.shares, allocations: undefined }, history);
        break;
      }
      if (original.classification === 'transfer' && metadata.transfer?.[0]) {
        const counterpart = await tx.getOptional<Posting>(
          "SELECT * FROM transactions WHERE user_id=? AND type='transfer_in' AND instr(note,?)>0",
          [owner, '[transfer:' + metadata.transfer[0] + ']']);
        if (!counterpart || counterpart.amount_cents !== amount) throw new Error('The original transfer is incomplete.');
        const group = { transfer: [draft.requestId], 'reversal-of': [posting.id] };
        plan.postings = [{ ...base, type: 'transfer_in', category_id: null, note: writeNote(title, { ...fields, ...group }) },
          { ...base, id: crypto.randomUUID(), account_id: counterpart.account_id, type: 'transfer_out', category_id: null,
            note: writeNote(title, group) }];
        break;
      }
      if (original.classification === 'loan-out' || original.classification === 'lent') {
        const debt = posting.debt_id && await tx.getOptional<LegacyDebt>('SELECT * FROM debts WHERE user_id=? AND id=?', [owner, posting.debt_id]);
        if (!debt || original.classification === 'lent' && debt.balance_remaining_cents !== amount) {
          throw new Error('Review later movements on the original loan before recording this reversal.');
        }
        plan.debt_change = { id: debt.id, expected: debt.balance_remaining_cents,
          remaining: original.classification === 'lent' ? 0 : debt.balance_remaining_cents - amount };
        plan.postings = [{ ...base, debt_id: debt.id, category_id: null,
          note: writeNote(title, { ...fields, reconcile: ['UPI payment reversal'], 'reversal-of': [posting.id] }) }];
        break;
      }
      if (posting.debt_id || (posting.type !== 'expense' && !metadata.reconcile) || metadata['stmt-batch']) {
        throw new Error('This entry needs reconciliation from its original ledger workflow.');
      }
      if (!metadata.reconcile) plan.neutralize_id = posting.id;
      plan.postings = [{ ...base, category_id: null,
        note: writeNote(title, { ...fields, reconcile: ['UPI payment reversal'], 'reversal-of': [posting.id] }) }];
      break;
    }
  }
  if (!['expense', 'income', 'cashback', 'refund', 'split', 'split-refund'].includes(classification)) plan.category_id = null;
  return plan;
}

export async function confirmPayments(owner: string, pairs: { payment: InboxPayment; draft: PaymentReview }[]) {
  const auth = await inboxSession(owner);
  const requests = await powerSync.readTransaction(async tx => {
    const plans = [];
    for (const pair of pairs) plans.push(await buildConfirmation(tx, owner, pair.payment, pair.draft));
    return plans;
  });
  const { data, error } = await supabase.rpc('confirm_upi_payments', { expected_owner: owner, requests })
    .setHeader('Authorization', auth.Authorization);
  if (error) {
    if (error.code === '40001') throw new Error('The inbox or related ledger entries changed. Refresh them before confirming.');
    if (error.code === '23505') throw new Error('A possible duplicate is already recorded. Review the matching ledger entries.');
    throw new Error('The payment could not be confirmed. Your inbox entry is still available.');
  }
  return data as { id: string; status: 'confirmed' | 'linked' | 'already_confirmed' }[];
}
