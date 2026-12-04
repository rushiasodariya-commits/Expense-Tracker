import type { Transaction } from '@powersync/web';
import { localDate, readNote, writeNote } from '../ledger';
import { useOwnerStore } from '../ownerPreferences';
import { powerSync } from '../powersync/db';
import { assertPostingCanDetach, insertPosting, isRefundablePosting, validatePostingReferences, type Posting } from '../transactions';
import { isStatementCredit, privateStatementText, readStatementPosting, statementDate, statementDirection,
  sanitizeStatementName, statementPostingType, validateStatementAmount, type StatementClassification, type StatementDraft } from './accounting';
import { statementPartyKey, validateStatementName } from './displayNames';
import { matchStatementDuplicates, statementIdentities } from './duplicates';
import type { StatementRow } from './parser';

export { readStatementPosting, summarizeStatementCash, type StatementDraft, type StatementClassification } from './accounting';
export { inspectStatementDuplicates, type DuplicateMatch } from './duplicates';
export const maxStatementBatchSize = 2_000;

function assertOwner(ownerId: string) {
  if (!ownerId || useOwnerStore.getState().owner !== ownerId) throw new Error('Open the verified ledger before importing.');
}

export async function loadStatementLedger(ownerId: string) {
  assertOwner(ownerId);
  return powerSync.getAll<Posting>('SELECT * FROM transactions WHERE user_id=? ORDER BY occurred_at DESC', [ownerId]);
}

async function statementTrash(tx: Pick<Transaction, 'getAll'>, ownerId: string) {
  const rows = await tx.getAll<{ payload: string }>('SELECT payload FROM transaction_trash WHERE user_id=?', [ownerId]);
  return rows.flatMap(row => JSON.parse(row.payload) as Posting[]);
}

export async function loadStatementDuplicateSources(ownerId: string) {
  assertOwner(ownerId);
  return powerSync.readTransaction(async tx => {
    const active = await tx.getAll<Posting>('SELECT * FROM transactions WHERE user_id=?', [ownerId]);
    return [...active, ...await statementTrash(tx, ownerId)];
  });
}

type Change = {
  classification: StatementClassification;
  categoryId?: string | null;
  link?: { id: string };
  description?: string;
};

function displayText(value: string, row: StatementRow) {
  // The source identifiers are useful to match transactions, never as display text.
  for (const identifier of [row.reference, row.merchantId]) {
    if (identifier) value = value.replaceAll(identifier, ' ');
  }
  return privateStatementText(value);
}

async function classify(tx: Transaction, posting: Posting, change: Change) {
  const type = statementPostingType(statementDirection(posting.type), change.classification);
  const { text, fields } = readNote(posting.note);
  fields['stmt-kind'] = [change.classification];
  delete fields.refund;
  let category_id = type === 'income' || type === 'expense' ? change.categoryId ?? null : null;
  if (isStatementCredit(change.classification)) {
    const source = change.link && await tx.getOptional<Posting>('SELECT * FROM transactions WHERE id=? AND user_id=?',
      [change.link.id, posting.user_id]);
    if (!source || source.id === posting.id || !isRefundablePosting(source) ||
        readNote(source.note).fields['shared-personal'] ||
        (change.classification !== 'reimbursement' && source.account_id !== posting.account_id)) {
      throw new Error('Choose an eligible original expense. Refunds and reversals use its payment account.');
    }
    if (localDate(new Date(posting.occurred_at)) < localDate(new Date(source.occurred_at))) {
      throw new Error('A refund or reimbursement cannot precede its original expense.');
    }
    const used = await tx.get<{ total: number }>(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM transactions WHERE user_id=? AND id<>? AND type='income' AND instr(note,?)>0",
      [posting.user_id, posting.id, '[refund:' + source.id + ']']);
    if (posting.amount_cents > source.amount_cents - used.total) {
      throw new Error('This credit exceeds the available amount on the original expense.');
    }
    fields.refund = [source.id];
    category_id = source.category_id;
  } else if (change.link) {
    throw new Error('Only a refund, reversal or reimbursement can link to an expense.');
  }
  if (change.description !== undefined) fields['stmt-edited'] = ['true'];
  return { ...posting, type, category_id, note: writeNote(
    change.description === undefined ? text : privateStatementText(change.description) || 'Statement payment', fields) };
}

export async function commitStatementBatch({ ownerId, accountId, drafts }: {
  ownerId: string; accountId: string; drafts: readonly StatementDraft[];
}) {
  assertOwner(ownerId);
  if (!drafts.length || drafts.length > maxStatementBatchSize) throw new Error('Choose between 1 and 2,000 statement rows per import.');
  if (new Set(drafts.map(({ row }) => row.sourceRow)).size !== drafts.length) throw new Error('Statement row IDs must be unique.');
  const rows = drafts.map(draft => draft.row);
  const [identities, partyKeys] = await Promise.all([
    statementIdentities(rows, accountId, ownerId),
    Promise.all(rows.map(row => statementPartyKey(ownerId, row.merchantId))),
  ]);
  return powerSync.writeTransaction(async tx => {
    assertOwner(ownerId);
    const existing = await tx.getAll<Posting>('SELECT * FROM transactions WHERE user_id=? AND account_id=?', [ownerId, accountId]);
    const matches = matchStatementDuplicates(rows, identities, [...existing, ...await statementTrash(tx, ownerId)], accountId, ownerId);
    const candidates = drafts.map((draft, index) => ({ draft, match: matches[index], partyKey: partyKeys[index] }));
    const pending = candidates.filter(({ draft, match }) => !draft.skip && (match.status === 'new' ||
      (match.status === 'possible' && draft.allowPossibleDuplicate)));
    const now = new Date().toISOString();
    const sourceIds = new Map<number, string>();
    const eligibleAccount = await tx.getOptional('SELECT id FROM accounts WHERE id=? AND user_id=? AND COALESCE(is_hidden,0)=0',
      [accountId, ownerId]);
    if (!eligibleAccount) throw new Error('Choose an available payment account.');
    for (const { draft, match } of candidates) {
      if (match.status === 'exact' && match.transactionId) sourceIds.set(draft.row.sourceRow, match.transactionId);
    }
    for (const { draft, match } of pending) sourceIds.set(draft.row.sourceRow, match.id);
    // Post original expenses first so credits can link to other rows in this transaction.
    pending.sort((a, b) => Number(isStatementCredit(a.draft.classification)) - Number(isStatementCredit(b.draft.classification)));
    const categoryIds = new Set((await tx.getAll<{ id: string }>('SELECT id FROM categories WHERE user_id=?', [ownerId])).map(row => row.id));
    for (const { draft, match, partyKey } of pending) {
      const { row, classification } = draft;
      validateStatementAmount(row.amountCents);
      const fields: Record<string, string[]> = {
        'stmt-batch': [match.batchId], 'stmt-kind': [classification], 'stmt-fingerprint': [match.fingerprint],
      };
      if (match.referenceHash) fields['stmt-ref'] = [match.referenceHash];
      if (match.legacyTokens.length) fields['stmt-token'] = match.legacyTokens;
      if (row.method) fields.method = [privateStatementText(row.method)];
      if (row.merchant) fields.merchant = [displayText(row.merchant, row)];
      if (partyKey) fields['stmt-party'] = [partyKey];
      const displayName = draft.displayName ?? sanitizeStatementName(row.displayMerchant);
      if (displayName) fields['stmt-name'] = [validateStatementName(displayName)];
      const posting: Posting = {
        id: match.id, user_id: ownerId, account_id: accountId, type: statementPostingType(row.direction, classification),
        occurred_at: statementDate(row.date), created_at: now, category_id: null, debt_id: null, amount_cents: row.amountCents,
        note: writeNote(displayText(row.description, row) || 'Statement payment', fields),
      };
      const targetId = draft.link && ('id' in draft.link ? draft.link.id : sourceIds.get(draft.link.sourceRow));
      if (draft.link && !targetId) throw new Error('Include the original expense before linking this credit.');
      const finalPosting = await classify(tx, posting, { ...draft, link: targetId ? { id: targetId } : undefined });
      if (finalPosting.category_id && !categoryIds.has(finalPosting.category_id)) throw new Error('Choose an available category.');
      await insertPosting(tx, finalPosting);
    }
    return { batchId: identities[0].batchId, imported: pending.length, skipped: drafts.length - pending.length };
  });
}

export async function updateStatementPosting(ownerId: string, id: string, change: Change) {
  return updateStatementPostings(ownerId, [{ ...change, id }]);
}

export async function renameStatementPosting(ownerId: string, id: string, proposed: string) {
  assertOwner(ownerId);
  const name = validateStatementName(proposed);
  await powerSync.writeTransaction(async tx => {
    assertOwner(ownerId);
    const posting = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE user_id=? AND id=?', [ownerId, id]);
    if (!posting || !readStatementPosting(posting)) throw new Error('This statement posting is no longer available.');
    const { text, fields } = readNote(posting.note);
    fields['stmt-name'] = [name];
    await tx.execute('UPDATE transactions SET note=? WHERE user_id=? AND id=?', [writeNote(text, fields), ownerId, id]);
  });
}

export async function updateStatementPostings(ownerId: string, changes: readonly (Change & { id: string })[]) {
  assertOwner(ownerId);
  if (!changes.length || changes.length > maxStatementBatchSize || new Set(changes.map(item => item.id)).size !== changes.length) {
    throw new Error('Choose between 1 and 2,000 distinct statement postings.');
  }
  await powerSync.writeTransaction(async tx => {
    assertOwner(ownerId);
    const ordered = [...changes].sort((a, b) => Number(isStatementCredit(a.classification)) - Number(isStatementCredit(b.classification)));
    for (const change of ordered) {
      await changeStatementPosting(tx, ownerId, change.id, change);
    }
  });
}

async function changeStatementPosting(tx: Transaction, ownerId: string, id: string, change: Change) {
  const previous = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE user_id=? AND id=?', [ownerId, id]);
  if (!previous || !readStatementPosting(previous)) throw new Error('This statement posting is no longer available.');
  const posting = await classify(tx, previous, { ...change, description: change.description ?? readNote(previous.note).text });
  if (previous.type !== posting.type || previous.category_id !== posting.category_id) {
    const dependent = await tx.getOptional(
      "SELECT id FROM transactions WHERE user_id=? AND type='income' AND instr(note,?)>0",
      [ownerId, '[refund:' + id + ']']);
    if (dependent) throw new Error('Reclassify linked credits before changing this expense.');
    if (readNote(previous.note).fields.subscription) throw new Error('This expense is linked to a subscription.');
    await assertPostingCanDetach(tx, ownerId, id);
  }
  await validatePostingReferences(tx, posting);
  await tx.execute('UPDATE transactions SET type=?,category_id=?,note=? WHERE user_id=? AND id=?',
    [posting.type, posting.category_id, posting.note, ownerId, id]);
}

export async function undoStatementBatch(ownerId: string, batchId: string) {
  assertOwner(ownerId);
  return powerSync.writeTransaction(async tx => {
    assertOwner(ownerId);
    const all = await tx.getAll<Posting>('SELECT * FROM transactions WHERE user_id=?', [ownerId]);
    const batch = all.filter(row => readStatementPosting(row)?.batchId === batchId);
    if (!batch.length) throw new Error('This import is no longer available.');
    if (batch.some(row => readStatementPosting(row)?.edited || readNote(row.note).fields.subscription)) {
      throw new Error('This import has edited entries and cannot be undone as a batch.');
    }
    const batchIds = new Set(batch.map(row => row.id));
    if (all.some(row => !batchIds.has(row.id) && readNote(row.note).fields.refund?.some(id => batchIds.has(id)))) {
      throw new Error('Reclassify linked credits from other imports before undoing this batch.');
    }
    for (const row of batch) await assertPostingCanDetach(tx, ownerId, row.id);
    batch.sort((a, b) => Number(!!readStatementPosting(b)?.link) - Number(!!readStatementPosting(a)?.link));
    // Soft-delete locally, using the existing recovery queue. The remote batch remains atomic.
    const deletedAt = new Date().toISOString();
    for (const row of batch) {
      await tx.execute('INSERT INTO transaction_trash (id,user_id,batch,deleted_at,payload) VALUES (?,?,?,?,?)',
        [crypto.randomUUID(), ownerId, batchId, deletedAt, JSON.stringify([row])]);
      await tx.execute('DELETE FROM transactions WHERE id=? AND user_id=?', [row.id, ownerId]);
    }
    return batch.length;
  });
}
