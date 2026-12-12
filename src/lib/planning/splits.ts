import type { Transaction } from '@powersync/web';
import { powerSync } from '../powersync/db';
import { assertPostingCanDetach, insertPosting, postingSelect, validatePostingReferences, type HistoryRow, type Posting } from '../transactions';
import { localDate, readNote, writeNote } from '../ledger';
import { stableId } from '../automation';
import { assertSharedEntry, memberAmount, ownerNet, SELF, type Allocation, type SettlementAllocation, type SharedEntry } from '../sharedMath';
import { requirePreservedAllocations, settlementParty, splitObligations, type Direction } from '../splitObligations';
import { checkedDay, sharedActivity, sharedPostings } from './store';

const postingFields = ['shared-cash', 'shared-personal', 'shared-refund', 'shared-settlement'];
export function activityPostings(tx: Pick<Transaction, 'getAll'>, owner: string, id: string) {
  return tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND (' + postingFields.map(() => 'instr(t.note,?)>0').join(' OR ') + ')',
    [owner, ...postingFields.map(field => '[' + field + ':' + id + ']')]);
}

async function updatePosting(tx: Transaction, existing: Posting | undefined, posting: Posting) {
  if (posting.account_id) await validatePostingReferences(tx, posting);
  if (!existing) return insertPosting(tx, posting);
  const fields = readNote(existing.note).fields;
  for (const key of postingFields) delete fields[key];
  const note = readNote(posting.note);
  await tx.execute('UPDATE transactions SET type=?,amount_cents=?,occurred_at=?,account_id=?,category_id=?,debt_id=NULL,note=? WHERE user_id=? AND id=?',
    [posting.type, posting.amount_cents, posting.occurred_at, posting.account_id, posting.category_id,
      writeNote(note.text, { ...fields, ...note.fields }), existing.user_id, existing.id]);
}

function canConvert(row: Posting) {
  const fields = readNote(row.note).fields;
  return row.type === 'expense' && row.account_id && !row.debt_id &&
    !['split', 'payment-split', 'refund', 'reconcile', 'subscription', 'payment-ref', 'stmt-batch', ...postingFields].some(key => fields[key]);
}

async function writeActivity(tx: Transaction, owner: string, id: string, occurred: string, entry: SharedEntry, exists: boolean) {
  assertSharedEntry(entry);
  if (exists) {
    await tx.execute('UPDATE shared_activity SET occurred_at=?,payload=? WHERE user_id=? AND id=?', [occurred, JSON.stringify(entry), owner, id]);
  } else {
    await tx.execute('INSERT INTO shared_activity(id,user_id,occurred_at,payload) VALUES (?,?,?,?)', [id, owner, occurred, JSON.stringify(entry)]);
  }
}

export async function saveSplit(owner: string, input: {
  id: string; day: string; entry: SharedEntry; editing: boolean; originalId?: string; ordinary?: boolean;
}) {
  const { id, entry, originalId, editing, ordinary } = input;
  const day = checkedDay(input.day);
  await powerSync.writeTransaction(async tx => {
    const rows = await sharedActivity(tx, owner);
    const previous = rows.find(row => row.id === id);
    if (previous && !editing) return;
    if (editing && previous?.entry.kind !== 'bill') throw new Error('This split expense is unavailable.');
    const occurred = previous && localDate(new Date(previous.occurred_at)) === input.day ? previous.occurred_at : day;
    const existing = previous ? await activityPostings(tx, owner, id) : [];
    if (existing.some(row => readNote(row.note).fields['payment-ref']) && previous &&
      (ordinary || previous.entry.account !== entry.account || previous.entry.amount !== entry.amount ||
        memberAmount(previous.entry.paid, SELF) !== memberAmount(entry.paid, SELF) || occurred !== previous.occurred_at)) {
      throw new Error('This expense has a confirmed bank payment. Keep its account, amount, payer and date as recorded by the bank.');
    }
    const before = splitObligations(rows);
    const dependents = rows.filter(row => row.entry.source === id || row.entry.allocations?.some(part => part.bill === id));
    const refunds = dependents.some(row => row.entry.kind !== 'settlement');
    if (refunds && previous && (ordinary || JSON.stringify({ ...previous.entry, title: '', notes: '' }) !==
      JSON.stringify({ ...entry, title: '', notes: '' }) || occurred !== previous.occurred_at)) {
      throw new Error('This bill has a refund or correction. Its original financial details are required for that history.');
    }
    if (ordinary && dependents.length) throw new Error('Resolve the linked settlements or refunds before converting this expense.');
    const afterRows = rows.filter(row => row.id !== id);
    if (!ordinary) afterRows.push({ id, occurred_at: occurred, user_id: owner, payload: '', entry });
    requirePreservedAllocations(before, splitObligations(afterRows));
    if (ordinary) {
      if (!previous || !existing.length) throw new Error('Choose an existing split expense.');
      const source = existing.find(row => row.account_id) ?? existing[0];
      await updatePosting(tx, source, { ...source, type: 'expense', amount_cents: entry.amount, occurred_at: occurred,
        account_id: entry.account, category_id: entry.category, note: entry.title });
      if (!entry.account) throw new Error('Choose a payment account.');
      for (const row of existing.filter(row => row.id !== source.id)) {
        await assertPostingCanDetach(tx, owner, row.id);
        await tx.execute('DELETE FROM transactions WHERE user_id=? AND id=?', [owner, row.id]);
      }
      await tx.execute('DELETE FROM shared_activity WHERE user_id=? AND id=?', [owner, id]);
      return;
    }
    const people = new Set([...entry.paid, ...entry.shares].map(row => row.person));
    if (people.size < 2 || !people.has(SELF)) throw new Error('Select at least one friend and include your share.');
    for (const person of people) {
      if (person !== SELF && !await tx.getOptional('SELECT id FROM friends WHERE user_id=? AND id=?', [owner, person])) {
        throw new Error('A selected friend is unavailable.');
      }
    }
    if (entry.category && !await tx.getOptional('SELECT id FROM categories WHERE user_id=? AND id=?', [owner, entry.category])) {
      throw new Error('Choose an available category.');
    }
    const original = originalId && await tx.getOptional<Posting>('SELECT * FROM transactions WHERE user_id=? AND id=?', [owner, originalId]);
    if (originalId && (!original || !canConvert(original) ||
      await tx.getOptional('SELECT id FROM transactions WHERE user_id=? AND instr(note,?)>0', [owner, '[refund:' + originalId + ']']))) {
      throw new Error('This expense has linked records that prevent conversion.');
    }
    const next = await sharedPostings(owner, id, occurred, entry);
    if (memberAmount(entry.paid, SELF) > 0 && !entry.account || !next.length) throw new Error('Choose a payment account or enter your share.');
    const reused = new Set<string>();
    for (const posting of next) {
      const sameLeg = existing.find(row => !!row.account_id === !!posting.account_id && !reused.has(row.id));
      const fallback = existing.find(row => !reused.has(row.id) && !next.some(leg => !!leg.account_id === !!row.account_id));
      const old = sameLeg ?? fallback ?? (original && !reused.has(original.id) ? original : undefined);
      if (old) reused.add(old.id);
      await updatePosting(tx, old, posting);
    }
    for (const row of existing.filter(row => !reused.has(row.id))) {
      await assertPostingCanDetach(tx, owner, row.id);
      await tx.execute('DELETE FROM transactions WHERE user_id=? AND id=?', [owner, row.id]);
    }
    await writeActivity(tx, owner, id, occurred, entry, !!previous);
  });
}

export async function deleteSplit(owner: string, id: string) {
  await powerSync.writeTransaction(async tx => {
    const activity = await sharedActivity(tx, owner);
    if (!activity.some(row => row.id === id && row.entry.kind === 'bill')) throw new Error('This bill is unavailable.');
    const without = activity.filter(row => row.id !== id);
    if (without.some(row => row.entry.source === id || row.entry.allocations?.some(part => part.bill === id))) {
      throw new Error('This bill has linked history. Resolve its settlements or refunds first.');
    }
    requirePreservedAllocations(splitObligations(activity), splitObligations(without));
    for (const row of await activityPostings(tx, owner, id)) {
      if (readNote(row.note).fields['payment-ref']) throw new Error('This bill includes a confirmed bank payment.');
      await assertPostingCanDetach(tx, owner, row.id);
      await tx.execute('DELETE FROM transactions WHERE user_id=? AND id=?', [owner, row.id]);
    }
    await tx.execute('DELETE FROM shared_activity WHERE user_id=? AND id=?', [owner, id]);
  });
}

export async function saveSettlement(owner: string, input: {
  id: string; friend: string; direction: Direction; day: string; account: string; notes: string;
  allocations: SettlementAllocation[]; linkedPosting?: string; confirmedSms?: boolean;
}) {
  const { id, friend, direction, allocations } = input;
  const amount = allocations.reduce((sum, row) => sum + row.amount, 0);
  const from = direction > 0 ? friend : SELF;
  const to = direction > 0 ? SELF : friend;
  const entry: SharedEntry = { kind: 'settlement', title: direction > 0 ? 'Repayment received' : 'Repayment paid',
    amount, notes: input.notes.trim(), paid: [{ person: from, amount }], shares: [{ person: to, amount }],
    account: input.account, category: null, event: null, linkedPosting: input.linkedPosting || undefined, allocations };
  const occurred = checkedDay(input.day);
  await powerSync.writeTransaction(async tx => {
    const activity = await sharedActivity(tx, owner);
    if (activity.some(row => row.id === id)) return;
    const before = splitObligations(activity);
    for (const part of allocations) {
      const item = before.obligations.find(row => row.bill.id === part.bill && row.friend === friend && row.direction === direction);
      if (!item || part.amount > item.amount - item.settled || input.day < localDate(new Date(item.bill.occurred_at))) {
        throw new Error('Check the date and amount for each selected expense.');
      }
    }
    if (entry.linkedPosting) {
      const row = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE user_id=? AND id=?', [owner, entry.linkedPosting]);
      const note = readNote(row?.note);
      if (!row || row.debt_id || row.type !== (direction > 0 ? 'income' : 'expense') || row.account_id !== input.account ||
        row.amount_cents !== amount || localDate(new Date(row.occurred_at)) !== input.day ||
        !(input.confirmedSms || note.fields['payment-ref'] || note.fields['sms-import']) || Object.keys(note.fields).some(field => /^(shared-|stmt-|reconcile|refund|split|payment-split|subscription)/.test(field)) ||
        await tx.getOptional('SELECT id FROM transactions WHERE user_id=? AND instr(note,?)>0', [owner, '[refund:' + row.id + ']'])) {
        throw new Error('Choose an unused imported payment with the same account, date, direction and amount.');
      }
      if (input.confirmedSms) note.fields['sms-import'] = ['1'];
      await tx.execute('UPDATE transactions SET note=? WHERE user_id=? AND id=?',
        [writeNote(note.text, { ...note.fields, 'shared-settlement': [id] }), owner, row.id]);
    } else {
      const [posting] = await sharedPostings(owner, id, occurred, entry);
      await validatePostingReferences(tx, posting);
      await insertPosting(tx, posting);
    }
    await writeActivity(tx, owner, id, occurred, entry, false);
  });
}

export async function removeAllocatedSettlement(owner: string, id: string) {
  await powerSync.writeTransaction(async tx => {
    const activity = await sharedActivity(tx, owner);
    const original = activity.find(row => row.id === id)?.entry;
    if (!original || original.kind !== 'settlement' || !original.allocations || activity.some(row => row.entry.source === id)) {
      throw new Error('This repayment must be corrected through its original history.');
    }
    for (const row of await activityPostings(tx, owner, id)) {
      if (row.id === original.linkedPosting) {
        const note = readNote(row.note);
        delete note.fields['shared-settlement'];
        await tx.execute('UPDATE transactions SET note=? WHERE user_id=? AND id=?', [writeNote(note.text, note.fields), owner, row.id]);
      } else {
        await assertPostingCanDetach(tx, owner, row.id);
        await tx.execute('DELETE FROM transactions WHERE user_id=? AND id=?', [owner, row.id]);
      }
    }
    await tx.execute('DELETE FROM shared_activity WHERE user_id=? AND id=?', [owner, id]);
  });
}

export async function repayLegacyBalance(owner: string, input: {
  id: string; debt: string; amount: number; direction: Direction; day: string; account: string; notes: string;
}) {
  const occurred = checkedDay(input.day);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM transactions WHERE user_id=? AND id=?', [owner, input.id])) return;
    const debt = await tx.getOptional<{ balance_remaining_cents: number }>(
      'SELECT balance_remaining_cents FROM debts WHERE user_id=? AND id=? AND settled_at IS NULL', [owner, input.debt]);
    const source = await tx.getOptional<{ occurred_at: string }>(
      'SELECT occurred_at FROM transactions WHERE user_id=? AND debt_id=? ORDER BY julianday(occurred_at),julianday(created_at),id LIMIT 1', [owner, input.debt]);
    if (!debt || !source || input.day < localDate(new Date(source.occurred_at)) || input.amount > debt.balance_remaining_cents * input.direction) {
      throw new Error('Check the date and outstanding balance.');
    }
    const posting: Posting = { id: input.id, user_id: owner, occurred_at: occurred, created_at: new Date().toISOString(),
      amount_cents: input.amount, account_id: input.account, category_id: null, debt_id: input.debt,
      type: input.direction > 0 ? 'income' : 'expense', note: writeNote(input.notes.trim() || 'Repayment',
        input.direction < 0 ? { 'payable-repayment': [input.debt] } : {}) };
    await validatePostingReferences(tx, posting);
    await insertPosting(tx, posting);
    const remaining = debt.balance_remaining_cents - input.direction * input.amount;
    await tx.execute('UPDATE debts SET balance_remaining_cents=?,settled_at=? WHERE user_id=? AND id=?',
      [remaining, remaining ? null : occurred, owner, input.debt]);
  });
}

export async function mergeFriends(owner: string, keep: string, duplicate: string) {
  if (keep === duplicate) throw new Error('Select two different friends.');
  function remap(allocations: Allocation[]) {
    const amounts = new Map<string, number>();
    for (const row of allocations) {
      const person = row.person === duplicate ? keep : row.person;
      amounts.set(person, (amounts.get(person) ?? 0) + row.amount);
    }
    return [...amounts].map(([person, amount]) => ({ person, amount }));
  }
  await powerSync.writeTransaction(async tx => {
    const people = await tx.getAll('SELECT id FROM friends WHERE user_id=? AND id IN (?,?)', [owner, keep, duplicate]);
    if (people.length !== 2) throw new Error('Both friends must still exist.');
    const activity = await sharedActivity(tx, owner);
    const revised = activity.map(row => {
      const entry = row.entry;
      if (![...entry.paid, ...entry.shares, ...(entry.ownerDelta ?? [])].some(part => part.person === duplicate)) return row;
      return { ...row, entry: { ...entry, paid: remap(entry.paid), shares: remap(entry.shares),
        ownerDelta: entry.kind === 'settlement' ? undefined : remap(ownerNet(entry)) } };
    });
    const before = splitObligations(activity);
    const after = splitObligations(revised);
    for (const [id, assigned] of before.allocations) {
      if ((after.unallocated.get(id) ?? 0) > (before.unallocated.get(id) ?? 0) ||
        (after.allocations.get(id) ?? []).reduce((sum, row) => sum + row.amount, 0) < assigned.reduce((sum, row) => sum + row.amount, 0)) {
        throw new Error('Merging these friends would change how existing settlements are allocated.');
      }
    }
    for (const row of revised.filter((row, index) => row !== activity[index])) await writeActivity(tx, owner, row.id, row.occurred_at, row.entry, true);
    const events = await tx.getAll<{ id: string; participants: string }>('SELECT id,participants FROM events WHERE user_id=?', [owner]);
    for (const event of events) {
      const ids = JSON.parse(event.participants) as string[];
      if (ids.includes(duplicate)) await tx.execute('UPDATE events SET participants=? WHERE user_id=? AND id=?',
        [JSON.stringify([...new Set(ids.map(id => id === duplicate ? keep : id))]), owner, event.id]);
    }
    await tx.execute('UPDATE friend_legacy_links SET friend_id=? WHERE user_id=? AND friend_id=?', [keep, owner, duplicate]);
    await tx.execute('DELETE FROM friends WHERE user_id=? AND id=?', [owner, duplicate]);
  });
}

// Marker-based conversion uses explicit links for every historical participant.
export async function upgradeLegacySplit(owner: string, id: string, legacyPayable: boolean) {
  return powerSync.writeTransaction(async tx => {
    const source = legacyPayable
      ? await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND t.id=?', [owner, id])
      : await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND instr(t.note,?)>0', [owner, '[split:' + id + ']']);
    const first = source.find(row => !row.debt_id) ?? source[0];
    if (!first || source.some(row => row.type !== 'expense' || row.account_id !== first.account_id || row.occurred_at !== first.occurred_at)) {
      throw new Error('The historical split contains mismatched account movements. Review the original records.');
    }
    if (legacyPayable && (first.account_id || !first.debt_id || !readNote(first.note).fields['friend-paid']?.includes(first.debt_id))) {
      throw new Error('This historical expense has no verified friend-paid marker.');
    }
    const bill = await stableId(owner + '|legacy-split|' + id);
    const shares = new Map<string, number>();
    let payer = SELF;
    const broughtForward: Array<{ row: Posting; friend: string }> = [];
    for (const row of source) {
      const fields = readNote(row.note).fields;
      if (fields['write-off'] || fields['payment-ref'] || fields['stmt-batch']) throw new Error('Keep this historical posting with its original bank or write-off records.');
      if (!row.debt_id) { shares.set(SELF, (shares.get(SELF) ?? 0) + row.amount_cents); continue; }
      const debt = await tx.getOptional<{ friend_id: string; original_amount_cents: number; balance_remaining_cents: number }>(
        'SELECT l.friend_id,d.original_amount_cents,d.balance_remaining_cents FROM debts d JOIN friend_legacy_links l ON l.user_id=d.user_id AND l.debt_id=d.id WHERE d.user_id=? AND d.id=?',
        [owner, row.debt_id]);
      if (!debt) throw new Error('Link each historical entry to the correct friend in Friends first.');
      const direction = legacyPayable ? -1 : 1;
      const repayments = await tx.getAll<Posting>('SELECT * FROM transactions WHERE user_id=? AND debt_id=? AND id<>?', [owner, row.debt_id, row.id]);
      if (Math.abs(debt.original_amount_cents) !== row.amount_cents ||
        repayments.some(payment => payment.type !== (legacyPayable ? 'expense' : 'income') || !payment.account_id ||
          readNote(payment.note).fields['payment-ref'] || readNote(payment.note).fields['stmt-batch']) ||
        repayments.reduce((sum, payment) => sum + payment.amount_cents, 0) !== row.amount_cents - direction * debt.balance_remaining_cents) {
        throw new Error('This historical balance requires review before conversion. Its recorded repayments are preserved.');
      }
      if (legacyPayable) payer = debt.friend_id;
      const participant = legacyPayable ? SELF : debt.friend_id;
      shares.set(participant, (shares.get(participant) ?? 0) + row.amount_cents);
      for (const payment of repayments) broughtForward.push({ row: payment, friend: debt.friend_id });
    }
    const amount = source.reduce((sum, row) => sum + row.amount_cents, 0);
    const entry: SharedEntry = {
      kind: 'bill', amount, title: readNote(first.note).text || 'Shared expense',
      paid: [{ person: payer, amount }], shares: [...shares].map(([person, cents]) => ({ person, amount: cents })),
      account: first.account_id, category: first.debt_id && !legacyPayable ? null : first.category_id, event: null,
    };
    const legs = await sharedPostings(owner, bill, first.occurred_at, entry);
    for (const [index, leg] of legs.entries()) await updatePosting(tx, index === 0 ? first : undefined, leg);
    const firstLeg = legs[0];
    const firstNote = readNote(firstLeg.note);
    const metadata = { ...readNote(first.note).fields, ...firstNote.fields };
    delete metadata.split;
    delete metadata['friend-paid'];
    await tx.execute('UPDATE transactions SET note=? WHERE user_id=? AND id=?', [writeNote(firstNote.text, metadata), owner, first.id]);
    await writeActivity(tx, owner, bill, first.occurred_at, entry, false);
    for (const { row, friend } of broughtForward) {
      const settlement = await stableId(owner + '|legacy-repayment|' + row.id);
      const from = legacyPayable ? SELF : friend;
      const to = legacyPayable ? friend : SELF;
      await writeActivity(tx, owner, settlement, row.occurred_at, { kind: 'settlement',
        title: readNote(row.note).text || 'Historical repayment', account: row.account_id, category: null, event: null,
        amount: row.amount_cents, paid: [{ person: from, amount: row.amount_cents }], shares: [{ person: to, amount: row.amount_cents }],
        allocations: [{ bill, amount: row.amount_cents }] }, false);
      const note = readNote(row.note);
      delete note.fields['payable-repayment'];
      await tx.execute('UPDATE transactions SET debt_id=NULL,note=? WHERE user_id=? AND id=?',
        [writeNote(note.text, { ...note.fields, 'shared-settlement': [settlement] }), owner, row.id]);
    }
    for (const row of source.filter(row => row.id !== first.id)) {
      await assertPostingCanDetach(tx, owner, row.id);
      await tx.execute('DELETE FROM transactions WHERE user_id=? AND id=?', [owner, row.id]);
    }
    for (const debt of new Set(source.map(row => row.debt_id).filter(Boolean))) {
      await tx.execute('DELETE FROM friend_legacy_links WHERE user_id=? AND debt_id=?', [owner, debt]);
      await tx.execute('DELETE FROM debts WHERE user_id=? AND id=?', [owner, debt]);
    }
    return first.id;
  });
}

export { settlementParty };
