import type { Transaction } from '@powersync/web';
import { powerSync } from '../powersync/db';
import { datedPosting, stableId, validDay } from '../automation';
import { CASH_MOVEMENT, localDate, MAX_POSTING, readNote, writeNote } from '../ledger';
import { groupPostings, insertPosting, postingSelect, validatePostingReferences, type HistoryRow, type Posting } from '../transactions';
import { activitySign, assertSharedEntry, memberAmount, refundShares, SELF, type SharedEntry, type SharedRow } from '../sharedMath';
import { requirePreservedAllocations, splitObligations, settlementParty } from '../splitObligations';

export type Friend = { id: string; name: string };
export type LegacyDebt = { id: string; borrower_name: string; original_amount_cents: number; balance_remaining_cents: number; settled_at: string | null; friend_id: string | null };
export type Event = { id: string; name: string; start_day: string; end_day: string; budget_cents: number | null; participants: string; categories: string; tags: string; archived: number };
export type Goal = { id: string; name: string; target_cents: number; target_day: string | null; account_id: string | null; archived: number };
export type Saving = { id: string; goal_id: string; account_id: string; other_account_id: string | null; delta_cents: number; reversal_of: string | null; note: string; occurred_at: string };
type Reader = Pick<Transaction, 'getAll' | 'getOptional'>;

export const eventPeople = (event: Event) => JSON.parse(event.participants) as string[];
export const ownerRows = <T>(table: 'friends' | 'events' | 'savings_goals' | 'savings_activity', owner: string) =>
  powerSync.getAll<T>('SELECT * FROM ' + table + ' WHERE user_id=? ORDER BY ' + (table === 'savings_activity' ? 'occurred_at' : 'created_at') + ' DESC,id', [owner]);

export async function sharedActivity(tx: Reader, owner: string) {
  const rows = await tx.getAll<SharedRow>('SELECT * FROM shared_activity WHERE user_id=? ORDER BY occurred_at DESC,id', [owner]);
  const entries = rows.map(row => ({ ...row, entry: JSON.parse(row.payload) as SharedEntry }));
  const byId = new Map(entries.map(row => [row.id, row.entry]));
  return entries.map(row => ({
    ...row, entry: row.entry.source && byId.has(row.entry.source) ? { ...row.entry, event: byId.get(row.entry.source)!.event } : row.entry,
  }));
}

export async function friendLedger(tx: Reader, owner: string) {
  const friends = await tx.getAll<Friend>('SELECT id,name FROM friends WHERE user_id=? ORDER BY name,id', [owner]);
  const debts = await tx.getAll<LegacyDebt>(
    'SELECT d.*,l.friend_id FROM debts d LEFT JOIN friend_legacy_links l ON l.user_id=d.user_id AND l.debt_id=d.id WHERE d.user_id=?', [owner]);
  const activity = await sharedActivity(tx, owner);
  const split = splitObligations(activity);
  const balance = (id: string, person: string) => ({
    id, person, outstanding: 0, shared: 0, legacy: 0, receivable: 0, payable: 0, pending: 0,
    billedToReceive: 0, billedToPay: 0, received: 0, paid: 0,
  });
  const balances = new Map(friends.map(friend => [friend.id, balance(friend.id, friend.name)]));
  function add(person: ReturnType<typeof balance>, signed: number, original: number, direction: number, kind: 'shared' | 'legacy') {
    person[kind] += signed;
    person.outstanding += signed;
    person.pending += Number(signed !== 0);
    if (direction > 0) { person.receivable += signed; person.billedToReceive += original; }
    else { person.payable -= signed; person.billedToPay += original; }
  }
  for (const item of split.obligations) {
    const person = balances.get(item.friend);
    if (person) add(person, (item.amount - item.settled) * item.direction, item.amount, item.direction, 'shared');
  }
  for (const row of activity) {
    if (row.entry.kind !== 'settlement' || row.entry.source || split.reversed.has(row.id)) continue;
    const { friend, direction } = settlementParty(row.entry);
    const person = friend && balances.get(friend);
    if (person) {
      person[direction > 0 ? 'received' : 'paid'] += row.entry.amount;
      const credit = split.unallocated.get(row.id) ?? 0;
      if (credit) add(person, -direction * credit, credit, -direction, 'shared');
    }
  }
  const postings = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND t.debt_id IS NOT NULL ORDER BY julianday(t.occurred_at),t.id', [owner]);
  const debtRows = new Map<string, HistoryRow[]>();
  for (const row of postings) {
    if (!row.debt_id) continue;
    const rows = debtRows.get(row.debt_id) ?? [];
    rows.push(row);
    debtRows.set(row.debt_id, rows);
  }
  for (const debt of debts) {
    const label = debt.borrower_name.trim();
    const id = debt.friend_id ?? 'legacy:' + debt.id;
    const person = balances.get(id) ?? balance(id, label);
    const entries = debtRows.get(debt.id) ?? [];
    const direction = debt.original_amount_cents < 0 || debt.balance_remaining_cents < 0 ||
      entries.some(row => readNote(row.note).fields['friend-paid']) || entries[0]?.type === 'income' ? -1 : 1;
    add(person, debt.settled_at ? 0 : debt.balance_remaining_cents, Math.abs(debt.original_amount_cents), direction, 'legacy');
    for (const row of entries) {
      if (row.type === (direction > 0 ? 'income' : 'expense') && !readNote(row.note).fields['friend-paid']) person[direction > 0 ? 'received' : 'paid'] += row.amount_cents;
    }
    balances.set(id, person);
  }
  return { friends, debts, debtRows, activity, split, balances: [...balances.values()] };
}

export type FriendLedger = Awaited<ReturnType<typeof friendLedger>>;
const friendName = (name: string) => name.trim().replace(/\s+/g, ' ');
const friendKey = (name: string) => friendName(name).normalize('NFKC').toLowerCase();

export async function saveFriend(owner: string, id: string, name: string, stableNameId = false) {
  name = friendName(name);
  if (!name || name.length > 80) throw new Error('Enter a name up to 80 characters.');
  return powerSync.writeTransaction(async tx => {
    const old = await tx.getOptional('SELECT id FROM friends WHERE id=? AND user_id=?', [id, owner]);
    const matches = (await tx.getAll<Friend>('SELECT id,name FROM friends WHERE user_id=? AND id<>? ORDER BY id', [owner, id]))
      .filter(row => friendKey(row.name) === friendKey(name));
    if (matches.length > 1 || old && matches.length) throw new Error('That name is already in use. Choose the existing friend or use a distinctive name.');
    if (matches.length) return matches[0];
    if (old) await tx.execute('UPDATE friends SET name=? WHERE id=? AND user_id=?', [name, id, owner]);
    else {
      if (stableNameId) {
        const stable = await stableId('friend|' + owner + '|' + friendKey(name));
        if (!await tx.getOptional('SELECT id FROM friends WHERE id=? AND user_id=?', [stable, owner])) id = stable;
      }
      await tx.execute('INSERT INTO friends (id,user_id,name,created_at) VALUES (?,?,?,?)', [id, owner, name, new Date().toISOString()]);
    }
    return { id, name };
  });
}

export async function linkLegacyDebt(owner: string, debtId: string, friendId: string) {
  await powerSync.writeTransaction(async tx => {
    await requireRow(tx, 'debts', owner, debtId);
    if (friendId) await requireRow(tx, 'friends', owner, friendId);
    const existing = await tx.getOptional<{ id: string }>('SELECT id FROM friend_legacy_links WHERE user_id=? AND debt_id=?', [owner, debtId]);
    if (existing && friendId) await tx.execute('UPDATE friend_legacy_links SET friend_id=? WHERE id=? AND user_id=?', [friendId, existing.id, owner]);
    else if (existing) await tx.execute('DELETE FROM friend_legacy_links WHERE id=? AND user_id=?', [existing.id, owner]);
    else if (friendId) await tx.execute('INSERT INTO friend_legacy_links (id,user_id,friend_id,debt_id) VALUES (?,?,?,?)', [await stableId('legacy|' + owner + '|' + debtId), owner, friendId, debtId]);
  });
}

async function requireRow(tx: Reader, table: 'accounts' | 'categories' | 'events' | 'friends' | 'debts', owner: string, id: string) {
  if (!await tx.getOptional('SELECT id FROM ' + table + ' WHERE id=? AND user_id=?', [id, owner])) throw new Error('A selected ledger record is unavailable.');
}

export async function sharedPostings(owner: string, id: string, occurredAt: string, entry: SharedEntry) {
  assertSharedEntry(entry);
  const postings: Posting[] = [];
  const sign = activitySign(entry);
  const cash = entry.linkedPosting ? 0 : entry.kind === 'settlement'
    ? memberAmount(entry.shares, SELF) - memberAmount(entry.paid, SELF)
    : -memberAmount(entry.paid, SELF) * sign;
  const personal = entry.kind === 'settlement' ? 0 : memberAmount(entry.shares, SELF) * sign;
  for (const leg of ['cash', 'personal'] as const) {
    const amount = leg === 'cash' ? cash : personal;
    if (!amount) continue;
    const account = leg === 'cash' ? entry.account : null;
    const type = leg === 'cash' ? (amount > 0 ? 'income' : 'expense') : (amount > 0 ? 'expense' : 'income');
    const key = leg === 'cash' ? (entry.kind === 'settlement' ? 'shared-settlement' : 'shared-cash') : type === 'income' ? 'shared-refund' : 'shared-personal';
    const posting: Posting = { id: await stableId(owner + '|shared|' + id + '|' + leg), user_id: owner, account_id: account,
      amount_cents: Math.abs(amount), type, category_id: leg === 'personal' ? entry.category : null, debt_id: null,
      note: writeNote(entry.title, { [key]: [id] }), occurred_at: occurredAt, created_at: new Date().toISOString() };
    postings.push(posting);
  }
  return postings;
}

async function insertShared(tx: Transaction, owner: string, id: string, occurredAt: string, entry: SharedEntry) {
  const postings = await sharedPostings(owner, id, occurredAt, entry);
  await tx.execute('INSERT INTO shared_activity (id,user_id,occurred_at,payload) VALUES (?,?,?,?)', [id, owner, occurredAt, JSON.stringify(entry)]);
  for (const posting of postings) {
    if (posting.account_id) await validatePostingReferences(tx, posting);
    await insertPosting(tx, posting);
  }
}

export function checkedDay(day: string) {
  if (!validDay(day) || day > localDate()) throw new Error('Choose a date through today.');
  return day === localDate() ? new Date().toISOString() : datedPosting(day);
}

export async function saveSharedBill(owner: string, id: string, day: string, input: Omit<SharedEntry, 'kind'>) {
  const occurredAt = checkedDay(day);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM shared_activity WHERE id=? AND user_id=?', [id, owner])) return;
    for (const person of new Set([...input.paid, ...input.shares].map(row => row.person))) if (person !== SELF) await requireRow(tx, 'friends', owner, person);
    if (!input.shares.some(row => row.person !== SELF && row.amount > 0) && !input.paid.some(row => row.person !== SELF && row.amount > 0)) {
      throw new Error('Choose at least one friend with a share or a payment.');
    }
    if (input.category) await requireRow(tx, 'categories', owner, input.category);
    if (input.event && !await tx.getOptional('SELECT id FROM events WHERE id=? AND user_id=? AND archived=0', [input.event, owner])) throw new Error('Choose an open event.');
    const entry: SharedEntry = { ...input, kind: 'bill', title: input.title.trim(), account: memberAmount(input.paid, SELF) ? input.account : null, source: undefined, ownerDelta: undefined };
    await insertShared(tx, owner, id, occurredAt, entry);
  });
}

export async function settleShared(owner: string, id: string, input: { friend: string; amount: number; account: string; day: string; event: string | null; direction: number }) {
  const occurredAt = checkedDay(input.day);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM shared_activity WHERE id=? AND user_id=?', [id, owner])) return;
    await requireRow(tx, 'friends', owner, input.friend);
    if (input.event) await requireRow(tx, 'events', owner, input.event);
    await insertShared(tx, owner, id, occurredAt, settlementEntry(await sharedActivity(tx, owner), input));
  });
}

export function settlementEntry(activity: Awaited<ReturnType<typeof sharedActivity>>,
  input: { friend: string; amount: number; account: string; day: string; event: string | null; direction: number }): SharedEntry {
  let remaining = input.amount;
  const allocations = [];
  for (const row of splitObligations(activity).obligations) {
    if (row.friend !== input.friend || row.direction !== input.direction ||
      (input.event && row.bill.entry.event !== input.event) || localDate(new Date(row.bill.occurred_at)) > input.day) continue;
    const amount = Math.min(remaining, row.amount - row.settled);
    if (amount > 0) allocations.push({ bill: row.bill.id, amount });
    remaining -= amount;
  }
  if (remaining || !allocations.length) {
    throw new Error('Check the settlement date, direction and outstanding balance.');
  }
  const paid = input.direction > 0 ? input.friend : SELF;
  const received = paid === SELF ? input.friend : SELF;
  return { kind: 'settlement', title: paid === SELF ? 'Settlement paid' : 'Settlement received',
    amount: input.amount, paid: [{ person: paid, amount: input.amount }], shares: [{ person: received, amount: input.amount }],
    account: input.account, event: input.event, category: null, allocations };
}

export async function reverseSettlement(owner: string, source: string) {
  const id = await stableId(owner + '|settlement-reversal|' + source);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM shared_activity WHERE id=? AND user_id=?', [id, owner])) return;
    const original = (await sharedActivity(tx, owner)).find(row => row.id === source)?.entry;
    if (original?.kind !== 'settlement' || original.source || original.linkedPosting) throw new Error('Choose an original manual settlement.');
    await insertShared(tx, owner, id, new Date().toISOString(), {
      ...original, source, title: 'Reversal · ' + original.title, paid: original.shares, shares: original.paid, allocations: undefined,
    });
  });
}

export async function refundShared(owner: string, id: string, input: { source: string; amount?: number; day: string; reason: string }) {
  const occurredAt = checkedDay(input.day);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM shared_activity WHERE id=? AND user_id=?', [id, owner])) return;
    const rows = await sharedActivity(tx, owner);
    const source = rows.find(row => row.id === input.source && row.entry.kind === 'bill');
    if (!source || !input.reason.trim() || input.day < localDate(new Date(source.occurred_at))) throw new Error('Choose an original bill, valid date and reason.');
    const children = rows.filter(row => row.entry.source === source.id).map(row => row.entry);
    const amount = input.amount ?? source.entry.amount - children.reduce((sum, child) => sum + child.amount, 0);
    const allocations = refundShares(source.entry, children, amount);
    const entry: SharedEntry = { ...source.entry, ...allocations, source: source.id, amount,
      title: input.reason.trim(), kind: input.amount === undefined ? 'correction' : 'refund' };
    requirePreservedAllocations(splitObligations(rows), splitObligations([...rows, { id, entry, occurred_at: occurredAt }]));
    await insertShared(tx, owner, id, occurredAt, entry);
  });
}

export async function saveEvent(owner: string, id: string, data: Omit<Event, 'id' | 'archived'>) {
  if (!data.name.trim() || !validDay(data.start_day) || !validDay(data.end_day) || data.start_day > data.end_day ||
      (data.budget_cents !== null && (!Number.isSafeInteger(data.budget_cents) || data.budget_cents <= 0 || data.budget_cents > MAX_POSTING))) {
    throw new Error('Check the event name, dates and budget.');
  }
  await powerSync.writeTransaction(async tx => {
    for (const person of new Set(eventPeople({ ...data, id, archived: 0 }))) await requireRow(tx, 'friends', owner, person);
    for (const category of JSON.parse(data.categories) as string[]) await requireRow(tx, 'categories', owner, category);
    const existing = await tx.getOptional('SELECT id FROM events WHERE id=? AND user_id=?', [id, owner]);
    const values = [data.name.trim(), data.start_day, data.end_day, data.budget_cents, data.participants, data.categories, data.tags];
    if (existing) await tx.execute('UPDATE events SET name=?,start_day=?,end_day=?,budget_cents=?,participants=?,categories=?,tags=? WHERE id=? AND user_id=?', [...values, id, owner]);
    else await tx.execute('INSERT INTO events (name,start_day,end_day,budget_cents,participants,categories,tags,id,user_id,archived,created_at) VALUES (?,?,?,?,?,?,?,?,?,0,?)', [...values, id, owner, new Date().toISOString()]);
  });
}

const sharedPosting = (note: string | null) => Object.keys(readNote(note).fields).some(key => ['shared-personal','shared-cash','shared-refund','shared-settlement'].includes(key));

export async function assignBillEvent(owner: string, id: string, event: string | null) {
  await powerSync.writeTransaction(async tx => {
    const entries = await sharedActivity(tx, owner);
    const bill = entries.find(row => row.id === id && row.entry.kind === 'bill');
    if (!bill) throw new Error('Choose an existing shared bill.');
    if (bill.entry.event === event) return;
    for (const eventId of [bill.entry.event, event]) {
      if (!eventId) continue;
      if (!await tx.getOptional('SELECT id FROM events WHERE id=? AND user_id=? AND archived=0', [eventId, owner])) throw new Error('Reopen the event before changing its bills.');
      if (entries.some(row => row.entry.kind === 'settlement' && row.entry.event === eventId)) throw new Error('This event already has recorded settlements.');
    }
    await tx.execute('UPDATE shared_activity SET payload=? WHERE id=? AND user_id=?', [JSON.stringify({ ...bill.entry, event }), id, owner]);
  });
}

export async function eventCandidates(owner: string) {
  const rows = await powerSync.getAll<HistoryRow>(postingSelect + " WHERE t.user_id=? AND t.type='expense' ORDER BY t.occurred_at DESC", [owner]);
  return groupPostings(rows.filter(row => !sharedPosting(row.note) && !readNote(row.note).fields.reconcile && !readNote(row.note).fields['payable-repayment']))
    .filter(row => ['Expense', 'Shared expense'].includes(row.type));
}

export async function linkExistingExpense(owner: string, event: string, postingId: string) {
  await powerSync.writeTransaction(async tx => {
    if (!await tx.getOptional('SELECT id FROM events WHERE id=? AND user_id=? AND archived=0', [event, owner])) throw new Error('Choose an open event.');
    const posting = await tx.getOptional<HistoryRow>(postingSelect + ' WHERE t.id=? AND t.user_id=?', [postingId, owner]);
    if (!posting || posting.type !== 'expense' || sharedPosting(posting.note) || readNote(posting.note).fields.reconcile ||
      (posting.debt_id && !readNote(posting.note).fields.split && !readNote(posting.note).fields['payment-split'] && posting.friend)) {
      throw new Error('Choose a personal or shared expense.');
    }
    // Candidate IDs are representatives of logical groups. Disallow a second
    // event link for another leg of the same group.
    const group = groupPostings(await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=?', [owner])).find(item => item.legs.some(leg => leg.id === postingId));
    if (!group) throw new Error('This expense is unavailable.');
    const linked = await tx.getAll<{ transaction_id: string }>('SELECT transaction_id FROM event_links WHERE user_id=?', [owner]);
    if (linked.some(row => group.legs.some(leg => leg.id === row.transaction_id))) throw new Error('This expense already belongs to an event.');
    await tx.execute('INSERT INTO event_links (id,user_id,event_id,transaction_id) VALUES (?,?,?,?)',
      [await stableId('event-posting|' + owner + '|' + group.representative.id), owner, event, group.representative.id]);
  });
}

export async function eventDetail(owner: string, event: string) {
  return powerSync.readTransaction(async tx => {
    const activity = (await sharedActivity(tx, owner)).filter(row => row.entry.event === event);
    const links = await tx.getAll<{ id: string; transaction_id: string }>('SELECT id,transaction_id FROM event_links WHERE user_id=? AND event_id=?', [owner, event]);
    const groups = links.length ? groupPostings(await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? ORDER BY t.occurred_at DESC', [owner])) : [];
    const legacy = links.flatMap(link => {
      const match = groups.find(group => group.legs.some(row => row.id === link.transaction_id));
      if (!match) return [];
      const personal = match.legs.reduce((sum, row) => sum + (!row.friend || readNote(row.note).fields['friend-paid'] ? row.amount_cents : 0), 0);
      const refunds = groups.filter(group => group.type === 'Refund' && match.legs.some(leg => readNote(group.representative.note).fields.refund?.[0] === leg.id))
        .reduce((sum, group) => sum + group.amount, 0);
      const cash = match.legs.filter(row => !!row.account_id).reduce((sum, row) => sum + row.amount_cents, 0);
      return [{ ...link, title: match.title, total: match.amount - refunds, personal: personal - refunds, paid: cash - refunds }];
    });
    const totals = legacy.reduce((sum, row) => ({ total: sum.total + row.total, personal: sum.personal + row.personal, paid: sum.paid + row.paid }), { total: 0, personal: 0, paid: 0 });
    const members = new Map<string, { paid: number; share: number; settled: number; net: number }>();
    for (const { entry } of activity) {
      const sign = activitySign(entry);
      if (entry.kind !== 'settlement') {
        totals.total += entry.amount * sign;
        totals.personal += memberAmount(entry.shares, SELF) * sign;
        totals.paid += memberAmount(entry.paid, SELF) * sign;
      }
      for (const person of new Set([...entry.paid, ...entry.shares].map(row => row.person))) {
        const values = members.get(person) ?? { paid: 0, share: 0, settled: 0, net: 0 };
        const paid = memberAmount(entry.paid, person) * sign;
        const share = memberAmount(entry.shares, person) * sign;
        if (entry.kind === 'settlement') values.settled += paid - share;
        else { values.paid += paid; values.share += share; }
        values.net += paid - share;
        members.set(person, values);
      }
    }
    return { activity, legacy, totals, members: [...members].map(([person, amounts]) => ({ person, ...amounts })) };
  });
}

export async function saveGoal(owner: string, id: string, data: Omit<Goal, 'id' | 'archived'>) {
  if (!data.name.trim() || !Number.isSafeInteger(data.target_cents) || data.target_cents <= 0 || data.target_cents > MAX_POSTING ||
      (data.target_day && !validDay(data.target_day))) throw new Error('Check the goal name, target and date.');
  await powerSync.writeTransaction(async tx => {
    if (data.account_id) await requireRow(tx, 'accounts', owner, data.account_id);
    const existing = await tx.getOptional('SELECT id FROM savings_goals WHERE id=? AND user_id=?', [id, owner]);
    const values = [data.name.trim(), data.target_cents, data.target_day, data.account_id, id, owner];
    if (existing) await tx.execute('UPDATE savings_goals SET name=?,target_cents=?,target_day=?,account_id=? WHERE id=? AND user_id=?', values);
    else await tx.execute('INSERT INTO savings_goals (name,target_cents,target_day,account_id,id,user_id,archived,created_at) VALUES (?,?,?,?,?,?,0,?)', [...values, new Date().toISOString()]);
  });
}

async function freeCash(tx: Reader, owner: string, id: string) {
  const balance = await tx.getOptional<{ free: number }>(
    'SELECT COALESCE(a.starting_balance_cents,0) + COALESCE((SELECT SUM(' + CASH_MOVEMENT + ') FROM transactions t WHERE t.account_id=a.id AND t.user_id=a.user_id),0) - COALESCE((SELECT SUM(delta_cents) FROM savings_activity s WHERE s.user_id=a.user_id AND s.account_id=a.id),0) AS free FROM accounts a WHERE a.id=? AND a.user_id=?', [id, owner]);
  if (!balance || !Number.isSafeInteger(balance.free)) throw new Error('This account balance is unavailable.');
  return balance.free;
}

type SavingsRequest = Omit<Saving, 'id' | 'occurred_at' | 'reversal_of'>;
async function insertSaving(tx: Transaction, owner: string, id: string, input: SavingsRequest, reversal: string | null) {
  const { goal_id, account_id, other_account_id, delta_cents } = input;
  if (!Number.isSafeInteger(delta_cents) || !delta_cents || Math.abs(delta_cents) > MAX_POSTING || account_id === other_account_id) throw new Error('Check the amount and accounts.');
  const goal = await tx.getOptional<Goal>('SELECT * FROM savings_goals WHERE user_id=? AND id=?', [owner, goal_id]);
  if (!goal || (goal.archived && !reversal && delta_cents > 0)) throw new Error('Reopen the goal before adding funds.');
  await requireRow(tx, 'accounts', owner, account_id);
  const reserved = await tx.getOptional<{ total: number }>('SELECT COALESCE(SUM(delta_cents),0) AS total FROM savings_activity WHERE user_id=? AND goal_id=? AND account_id=?', [owner, goal_id, account_id]);
  if (delta_cents < 0 && -delta_cents > (reserved?.total ?? 0)) throw new Error('This goal has less reserved in that account.');
  if (delta_cents > 0 && await freeCash(tx, owner, other_account_id ?? account_id) < delta_cents) throw new Error('There is not enough unreserved cash in that account.');
  if (other_account_id) await requireRow(tx, 'accounts', owner, other_account_id);
  if (other_account_id && await freeCash(tx, owner, account_id) < 0) {
    throw new Error('The reserve account has a cash shortfall. Release an earmark or add funds before transferring.');
  }
  const now = new Date().toISOString();
  await tx.execute('INSERT INTO savings_activity (id,user_id,goal_id,account_id,other_account_id,delta_cents,reversal_of,note,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [id, owner, goal_id, account_id, other_account_id, delta_cents, reversal, input.note.trim(), now]);
  if (!other_account_id) return;
  const from = delta_cents > 0 ? other_account_id : account_id;
  const to = delta_cents > 0 ? account_id : other_account_id;
  for (const [type, account] of [['transfer_out', from], ['transfer_in', to]]) {
    await insertPosting(tx, { id: await stableId(owner + '|saving|' + id + '|' + type), user_id: owner, type, account_id: account,
      category_id: null, debt_id: null, amount_cents: Math.abs(delta_cents), occurred_at: now, created_at: now,
      note: writeNote(input.note.trim() || (delta_cents > 0 ? 'Savings contribution' : 'Savings withdrawal'), { transfer: [id], 'saving-transfer': [id] }) });
  }
}

export async function adjustSavings(owner: string, id: string, input: SavingsRequest) {
  await powerSync.writeTransaction(async tx => {
    if (!await tx.getOptional('SELECT id FROM savings_activity WHERE id=? AND user_id=?', [id, owner])) await insertSaving(tx, owner, id, input, null);
  });
}

export async function undoSavings(owner: string, source: string, correction?: number) {
  const id = await stableId(owner + '|saving-reversal|' + source);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM savings_activity WHERE id=? AND user_id=?', [id, owner])) return;
    const old = await tx.getOptional<Saving>('SELECT * FROM savings_activity WHERE id=? AND user_id=? AND reversal_of IS NULL', [source, owner]);
    if (!old) throw new Error('Only a posted contribution or withdrawal can be corrected.');
    await insertSaving(tx, owner, id, { ...old, delta_cents: -old.delta_cents, note: 'Reversal · ' + old.note }, source);
    if (correction !== undefined) await insertSaving(tx, owner, await stableId(id + '|replacement'), { ...old, delta_cents: Math.sign(old.delta_cents) * correction, note: 'Corrected · ' + old.note }, null);
  });
}

export async function setArchived(owner: string, table: 'events' | 'savings_goals', id: string, archived: boolean) {
  await powerSync.execute('UPDATE ' + table + ' SET archived=? WHERE id=? AND user_id=?', [archived ? 1 : 0, id, owner]);
}
