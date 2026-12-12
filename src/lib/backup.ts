import { z } from 'zod';
import type { Transaction } from '@powersync/web';
import { powerSync } from './powersync/db';
import { postingSelect, resolveRefundSource, type HistoryRow } from './transactions';
import { CASH_MOVEMENT, MAX_POSTING, PERSONAL_INCOME, PERSONAL_SPEND, readNote, SIGNED_SPEND } from './ledger';
import { csvCell } from './privateFiles';
import { dashboardWidgets, type OwnerPreferences } from './ownerPreferences';
import { assertSharedEntry, memberAmount, SELF } from './sharedMath';

const id = z.string().min(1).max(200);
const text = z.string().max(10_000);
const instant = z.string().refine(value => value.length <= 64 && Number.isFinite(Date.parse(value)));
const cents = z.number().int();
const allocation = z.object({ person: id, amount: cents });
const sharedEntry = z.object({ kind: z.enum(['bill','settlement','refund','correction']), title: text, amount: cents,
  account: id.nullable(), category: id.nullable(), event: id.nullable(), paid: z.array(allocation), shares: z.array(allocation),
  source: id.optional(), ownerDelta: z.array(allocation).optional(), notes: text.optional(),
  allocations: z.array(z.object({ bill: id, amount: cents })).optional(), linkedPosting: id.optional() });
const ownerRow = { id, user_id: id };
const created = { ...ownerRow, created_at: instant.nullable() };
const flag = z.number().int().min(0).max(1).nullable();
const posting = z.object({
  ...created, amount_cents: cents, type: z.enum(['income', 'expense', 'transfer_in', 'transfer_out']),
  occurred_at: instant, account_id: id.nullable(), category_id: id.nullable(), debt_id: id.nullable(), note: text.nullable(),
});
const schemas = {
  user_settings: z.object({ ...created, base_currency: text.nullable(), has_seen_tutorial: flag, deleted_at: instant.nullable() }),
  accounts: z.object({ ...created, name: text, starting_balance_cents: cents, is_hidden: flag }),
  categories: z.object({ ...created, name: text, icon: text.nullable(), is_default_uncategorized: flag }),
  debts: z.object({ ...created, borrower_name: text, original_amount_cents: cents, balance_remaining_cents: cents, settled_at: instant.nullable() }),
  budgets: z.object({ ...created, name: text, target_amount_cents: cents, is_primary: flag }),
  budget_categories: z.object({ id, budget_id: id, category_id: id, modifier: z.number().finite() }),
  subscriptions: z.object({ ...created, name: text, amount_cents: cents, category_id: id.nullable(), account_id: id.nullable(), recurrence_interval: text, next_due_date: instant, is_active: flag, anchor_date: instant.nullable().optional(), ended_at: instant.nullable().optional() }),
  receipt_presets: z.object({ ...created, vendor: text, amount_cents: cents.nullable(), category_id: id.nullable(), note: text.nullable() }),
  transactions: posting,
  transaction_trash: z.object({ ...ownerRow, batch: id, deleted_at: instant, payload: z.string().max(200_000) }),
  friends: z.object({ ...created, name: text }),
  events: z.object({ ...created, name: text, start_day: instant, end_day: instant, budget_cents: cents.nullable(),
    participants: text, categories: text, tags: text, archived: flag }),
  shared_activity: z.object({ ...ownerRow, occurred_at: instant, payload: z.string().max(80_000) }),
  event_links: z.object({ ...ownerRow, event_id: id, transaction_id: id }),
  friend_legacy_links: z.object({ ...ownerRow, friend_id: id, debt_id: id }),
  savings_goals: z.object({ ...created, name: text, target_cents: cents, target_day: instant.nullable(), account_id: id.nullable(), archived: flag }),
  savings_activity: z.object({ ...ownerRow, goal_id: id, account_id: id, other_account_id: id.nullable(), delta_cents: cents, reversal_of: id.nullable(), note: text, occurred_at: instant }),
  receipts: z.object({ ...created, transaction_id: id, name: text, mime: z.literal('image/jpeg'), size: cents.min(1).max(2500000),
    uploaded: z.number().int().min(-1).max(1), removed: flag }),
  receipt_files: z.object({ ...ownerRow, content: z.string().max(3_333_336).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
};
const favorite = z.object({ id, label: text, amount: text, categoryId: z.string(), accountId: z.string(), method: text, note: text });
const settings = z.object({
  theme: z.enum(['dark', 'light', 'system']), masked: z.boolean(), haptics: z.boolean(), lastAccount: z.string(),
  pinnedCategories: z.array(id).max(1000), favorites: z.array(favorite).max(200), retentionDays: z.number().int().min(1).max(365),
  merchantRules: z.record(z.string().max(160), id).optional(),
  bankAccounts: z.record(z.string().regex(/^\d{3,4}$/), id).optional(),
  widgets: z.array(z.enum(dashboardWidgets)).max(dashboardWidgets.length),
  hiddenWidgets: z.array(z.enum(dashboardWidgets)).max(dashboardWidgets.length),
  categoryColors: z.record(id, z.string().regex(/^#[\da-f]{6}$/i)).optional(),
  currency: text, accent: z.string().regex(/^(?:#[0-9a-f]{6})?$/i), defaultAccount: id.nullable(),
});

const backupSchema = z.object({
  format: z.literal('expense-tracker'), version: z.union([z.literal(1), z.literal(2)]), owner: id, exportedAt: instant,
  tables: z.object({
    user_settings: z.array(schemas.user_settings),
    accounts: z.array(schemas.accounts), categories: z.array(schemas.categories), debts: z.array(schemas.debts),
    budgets: z.array(schemas.budgets), budget_categories: z.array(schemas.budget_categories), subscriptions: z.array(schemas.subscriptions),
    receipt_presets: z.array(schemas.receipt_presets), transactions: z.array(schemas.transactions),
    transaction_trash: z.array(schemas.transaction_trash),
    friends: z.array(schemas.friends).default([]), events: z.array(schemas.events).default([]),
    shared_activity: z.array(schemas.shared_activity).default([]), event_links: z.array(schemas.event_links).default([]),
    friend_legacy_links: z.array(schemas.friend_legacy_links).default([]),
    savings_goals: z.array(schemas.savings_goals).default([]), savings_activity: z.array(schemas.savings_activity).default([]),
    receipts: z.array(schemas.receipts).default([]), receipt_files: z.array(schemas.receipt_files).default([]),
  }),
  settings,
  attachments: z.object({ status: z.enum(['not-stored-by-app','included']), files: z.array(z.object({ id, local: z.boolean() })) }),
});
type Backup = z.infer<typeof backupSchema>;
type Table = keyof typeof schemas;
type Row = Record<string, string | number | null> & { id: string };
const tablesToCopy = Object.keys(schemas) as Table[];

async function getRows(tx: Transaction, table: Table, owner: string, includeRemoved = false) {
  if (table === 'budget_categories') {
    return tx.getAll<Row>('SELECT bc.* FROM budget_categories bc JOIN budgets b ON bc.budget_id=b.id WHERE b.user_id=?', [owner]);
  }
  return tx.getAll<Row>(`SELECT * FROM ${table} WHERE user_id=?${table === 'receipts' && !includeRemoved ? ' AND removed=0' : ''}`, [owner]);
}

export function validateBackup(input: unknown, owner: string) {
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success) throw new Error('Backup format or field values are invalid.');
  const backup = parsed.data;
  if (backup.owner !== owner) throw new Error('This backup belongs to a different workspace.');
  for (const table of tablesToCopy) {
    const seen = new Set<string>();
    for (const row of backup.tables[table]) {
      if (seen.has(row.id) || ('user_id' in row && row.user_id !== owner)) throw new Error('Backup contains duplicate IDs or another owner’s records.');
      seen.add(row.id);
    }
  }
  const { accounts, budgets, budget_categories, categories, debts, receipt_presets, subscriptions, transactions, transaction_trash } = backup.tables;
  const accountsById = new Set(accounts.map(row => row.id));
  const categoriesById = new Set(categories.map(row => row.id));
  const budgetsById = new Set(budgets.map(row => row.id));
  const debtsById = new Set(debts.map(row => row.id));
  const postingIds = new Set(transactions.map(row => row.id));
  const trashPostingIds = new Set<string>();
  const legacyGroups = new Map<string, number>();
  for (const row of transactions) if (row.debt_id && ['expense', 'transfer_in', 'transfer_out'].includes(row.type)) {
    const key = (row.type.startsWith('transfer_') ? 'transfer:' : 'split:') + row.debt_id;
    legacyGroups.set(key, (legacyGroups.get(key) ?? 0) + 1);
  }
  const invalidPosting = (row: z.infer<typeof posting>) => (row.account_id && !accountsById.has(row.account_id))
    || (row.category_id && !categoriesById.has(row.category_id)) || row.amount_cents < 0;
  const links = new Set<string>();
  if (budget_categories.some(row => {
    const key = row.budget_id + '|' + row.category_id;
    if (links.has(key)) return true;
    links.add(key);
    return !budgetsById.has(row.budget_id) || !categoriesById.has(row.category_id);
  }) || subscriptions.some(row => (row.account_id && !accountsById.has(row.account_id)) || (row.category_id && !categoriesById.has(row.category_id)))
    || receipt_presets.some(row => row.category_id && !categoriesById.has(row.category_id))
    || transactions.some(row => invalidPosting(row) || (row.debt_id && !debtsById.has(row.debt_id)
      && (legacyGroups.get((row.type.startsWith('transfer_') ? 'transfer:' : 'split:') + row.debt_id) ?? 0) < 2)
      || readNote(row.note).fields.refund?.some(reference => !postingIds.has(reference))
      || readNote(row.note).fields['reversal-of']?.some(reference => !postingIds.has(reference)))) {
    throw new Error('Backup contains missing or invalid financial relationships.');
  }
  for (const row of transaction_trash) {
    const legs = z.array(posting).min(1).safeParse(JSON.parse(row.payload));
    if (!legs.success || legs.data.some(leg => leg.user_id !== owner) || new Set(legs.data.map(leg => leg.id)).size !== legs.data.length) {
      throw new Error('Backup contains an invalid Trash entry.');
    }
    for (const leg of legs.data) {
      if (postingIds.has(leg.id) || trashPostingIds.has(leg.id)) throw new Error('The same posting appears twice across History and Trash.');
      trashPostingIds.add(leg.id);
    }
  }
  const planned = backup.tables;
  const friendIds = new Set(planned.friends.map(row => row.id));
  const eventIds = new Set(planned.events.map(row => row.id));
  const goalIds = new Set(planned.savings_goals.map(row => row.id));
  const savingsIds = new Set(planned.savings_activity.map(row => row.id));
  const postingOrTrash = new Set([...postingIds, ...trashPostingIds]);
  const receiptById = new Map(planned.receipts.map(row => [row.id,row]));
  if (planned.events.some(row => !Array.isArray(JSON.parse(row.participants)) || (JSON.parse(row.participants) as string[]).some(value => !friendIds.has(value))
    || !Array.isArray(JSON.parse(row.categories)) || !Array.isArray(JSON.parse(row.tags))) ||
    planned.event_links.some(row => !postingIds.has(row.transaction_id) || !eventIds.has(row.event_id)) ||
    planned.friend_legacy_links.some(row => !friendIds.has(row.friend_id) || !debtsById.has(row.debt_id)) ||
    planned.savings_goals.some(row => row.target_cents<=0 || (row.account_id && !accountsById.has(row.account_id))) ||
    planned.savings_activity.some(row => !row.delta_cents || Math.abs(row.delta_cents)>MAX_POSTING || row.account_id===row.other_account_id || !goalIds.has(row.goal_id) || !accountsById.has(row.account_id) ||
      (row.other_account_id && !accountsById.has(row.other_account_id)) || (row.reversal_of && !savingsIds.has(row.reversal_of))) ||
    planned.receipts.some(row => !postingOrTrash.has(row.transaction_id)) ||
    planned.receipt_files.some(row => {
      const receipt = receiptById.get(row.id);
      return !receipt || !row.content.startsWith('/9j/') || Math.floor(row.content.replace(/=+$/,'').length*3/4)!==receipt.size;
    })) throw new Error('Backup contains invalid planning or attachment relationships.');
  if (backup.attachments.status === 'included') {
    const manifest = new Map(backup.attachments.files.map(row => [row.id, row.local]));
    const bodies = new Set(planned.receipt_files.map(row => row.id));
    if (manifest.size !== backup.attachments.files.length || manifest.size !== planned.receipts.length ||
        planned.receipts.some(row => manifest.get(row.id) !== bodies.has(row.id))) throw new Error('Backup receipt manifest does not match its records.');
  } else if (backup.attachments.files.length || planned.receipts.length || planned.receipt_files.length) {
    throw new Error('Backup receipt format does not match its records.');
  }
  const journal = new Map(planned.shared_activity.map(row => [row.id, sharedEntry.parse(JSON.parse(row.payload))]));
  const refunds = new Map<string, { amount: number; paid: Map<string, number>; shares: Map<string, number> }>();
  const reversedSettlements = new Set<string>();
  for (const [rowId, entry] of journal) {
    assertSharedEntry(entry);
    const refund = entry.kind === 'refund' || entry.kind === 'correction';
    const original = entry.source ? journal.get(entry.source) : undefined;
    if ((refund && original?.kind !== 'bill') || (entry.kind === 'bill' && entry.source) ||
        (entry.kind === 'settlement' && (!entry.account || entry.source && (original?.kind !== 'settlement' || original.source ||
          original.account !== entry.account || original.amount !== entry.amount ||
          original.paid.some(part => memberAmount(entry.shares, part.person) !== part.amount) ||
          original.shares.some(part => memberAmount(entry.paid, part.person) !== part.amount)))) ||
        (entry.source && (entry.source === rowId || !original)) || (entry.event && !eventIds.has(entry.event)) ||
        (entry.category && !categoriesById.has(entry.category)) ||
        (entry.account && !accountsById.has(entry.account)) ||
        (entry.kind !== 'settlement' && !!memberAmount(entry.paid, SELF) !== !!entry.account && !refund) ||
        (entry.ownerDelta && (entry.kind === 'settlement' || entry.ownerDelta.reduce((sum, part) => sum + part.amount, 0) !==
          (memberAmount(entry.paid, SELF) - memberAmount(entry.shares, SELF)) * (refund ? -1 : 1))) ||
        (entry.allocations && entry.allocations.some(part => journal.get(part.bill)?.kind !== 'bill')) ||
        (entry.linkedPosting && (entry.kind !== 'settlement' || !planned.transactions.some(posting =>
          posting.id === entry.linkedPosting && posting.account_id === entry.account && posting.amount_cents === entry.amount &&
          readNote(posting.note).fields['shared-settlement']?.includes(rowId)))) ||
        [...entry.paid,...entry.shares,...(entry.ownerDelta ?? [])].some(part => part.person !== SELF && !friendIds.has(part.person))) {
      throw new Error('Backup contains an invalid shared entry.');
    }
    if (entry.kind === 'settlement' && entry.source) {
      if (reversedSettlements.has(entry.source)) throw new Error('A settlement is reversed more than once.');
      reversedSettlements.add(entry.source);
    }
    if (refund && original && entry.source) {
      const sum = refunds.get(entry.source) ?? { amount: 0, paid: new Map<string, number>(), shares: new Map<string, number>() };
      sum.amount += entry.amount;
      if (sum.amount > original.amount || entry.account !== original.account || entry.category !== original.category) throw new Error('Shared refunds exceed or conflict with their original bill.');
      for (const kind of ['paid','shares'] as const) for (const part of entry[kind]) {
        const updated = (sum[kind].get(part.person) ?? 0) + part.amount;
        if (updated > memberAmount(original[kind], part.person)) throw new Error('A shared refund exceeds the original allocation.');
        sum[kind].set(part.person, updated);
      }
      refunds.set(entry.source, sum);
    }
  }
  return backup;
}

export async function createBackup(owner: string, prefs: OwnerPreferences, currency: string, accent: string, defaultAccount: string | null) {
  const copied = await powerSync.readTransaction(async tx => {
    const result = Object.fromEntries(await Promise.all(tablesToCopy.map(async table => [table, await getRows(tx, table, owner)])));
    return result as Record<Table, Row[]>;
  });
  const { lock: _lock, draft: _draft, ...preferences } = prefs;
  return backupSchema.parse({
    format: 'expense-tracker', version: 2, owner, exportedAt: new Date().toISOString(), tables: copied,
    settings: { ...preferences, currency, accent, defaultAccount },
    attachments: { status: 'included', files: copied.receipts.map(row => ({ id: row.id, local: copied.receipt_files.some(file => file.id===row.id) })) },
  });
}

async function mergePlan(tx: Transaction, owner: string, backup: Backup) {
  const counts: { name: string; add: number; existing: number }[] = [];
  const additions = new Map<Table, Row[]>();
  const currentAccounts = await getRows(tx, 'accounts', owner);
  const removedReceipts = new Set((await getRows(tx,'receipts',owner,true)).filter(row => row.removed===1).map(row => row.id));
  const hiddenAccounts = new Set([...currentAccounts, ...backup.tables.accounts.filter(row => !currentAccounts.some(existing => existing.id === row.id))]
    .filter(row => row.is_hidden === 1).map(row => row.id));
  let balanceImpact = 0;
  for (const name of tablesToCopy) {
    const current = await getRows(tx, name, owner, true);
    const ids = new Set(current.map(row => row.id));
    const records = (backup.tables[name] as Row[]).filter(row => !ids.has(row.id) && (name !== 'receipt_files' || !removedReceipts.has(row.id)) && !current.some(existing =>
      (name === 'budget_categories' && existing.budget_id === row.budget_id && existing.category_id === row.category_id) || name === 'user_settings'));
    counts.push({ name, add: records.length, existing: backup.tables[name].length - records.length });
    additions.set(name, records);
    if (name === 'accounts') balanceImpact += records.reduce((sum, row) => sum + (hiddenAccounts.has(row.id) ? 0 : Number(row.starting_balance_cents)), 0);
    if (name === 'savings_activity') balanceImpact -= records.reduce((sum, row) => sum + (hiddenAccounts.has(String(row.account_id)) ? 0 : Number(row.delta_cents)),0);
    if (name === 'transactions') balanceImpact += records.reduce((sum, row) => sum +
      (typeof row.account_id !== 'string' || hiddenAccounts.has(row.account_id) ? 0 : Number(row.amount_cents) * (row.type === 'expense' || row.type === 'transfer_out' ? -1 : 1)), 0);
  }
  const activeIncoming = new Set((additions.get('transactions') ?? []).map(row => row.id));
  const archived = await getRows(tx, 'transaction_trash', owner);
  const trashIds = (archive: Row[]) => archive.flatMap(row => (JSON.parse(String(row.payload)) as { id: string }[]).map(posting => posting.id));
  const archivedIds = new Set(trashIds(archived));
  if ([...activeIncoming].some(id => archivedIds.has(id))) throw new Error('An expense from this backup is already in Trash. Restore it from Trash before merging the backup.');
  const incomingTrash = additions.get('transaction_trash') ?? [];
  if (incomingTrash.length) {
    const current = new Set((await getRows(tx, 'transactions', owner)).map(row => row.id));
    if (trashIds(incomingTrash).some(id => current.has(id) || archivedIds.has(id))) {
      throw new Error('The backup would duplicate a History or Trash entry. Review those records before merging.');
    }
  }
  return { counts, balanceImpact, additions };
}

export async function previewRestore(owner: string, backup: Backup) {
  const { counts, balanceImpact } = await powerSync.readTransaction(tx => mergePlan(tx, owner, backup));
  return { counts, balanceImpact };
}

export async function restoreBackup(owner: string, backup: Backup, expected: Awaited<ReturnType<typeof previewRestore>>) {
  await powerSync.writeTransaction(async tx => {
    const { additions, counts, balanceImpact } = await mergePlan(tx, owner, backup);
    if (JSON.stringify({ counts, balanceImpact }) !== JSON.stringify(expected)) throw new Error('Workspace changed after preview. Reopen the backup to review it again.');
    for (const [table, rows] of additions) {
      const ordered = table === 'transactions' ? [...rows].sort((a, b) =>
        Number(Boolean(readNote(String(a.note ?? '')).fields.refund)) - Number(Boolean(readNote(String(b.note ?? '')).fields.refund))) : rows;
      for (const row of ordered) {
        const noteFields = table === 'transactions' ? readNote(String(row.note ?? '')).fields : {};
        const refund = noteFields.refund?.[0];
        if (refund) {
          if (row.type !== 'income' || row.debt_id) throw new Error('The backup contains an invalid refund.');
          const crossAccount = noteFields['stmt-batch'] && noteFields['stmt-kind']?.[0] === 'reimbursement';
          const source = await resolveRefundSource(tx, owner, refund, Number(row.amount_cents), String(row.occurred_at),
            crossAccount ? undefined : row.account_id as string | null);
          if (row.category_id !== source.category_id) throw new Error('A refund category conflicts with its original expense in this workspace.');
        }
        const keys = Object.keys(row);
        await tx.execute(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, Object.values(row));
      }
    }
    const savingRows = additions.get('savings_activity') ?? [];
    const savedIds = new Set(backup.tables.savings_activity.map(row => row.id));
    for (const account of new Set(savingRows.map(row => row.account_id))) {
      const journal = await tx.getAll<{ id: string; goal_id: string; delta_cents: number }>('SELECT id,goal_id,delta_cents FROM savings_activity WHERE user_id=? AND account_id=?', [owner, account]);
      const reserves = new Map<string, number>();
      for (const row of journal) reserves.set(row.goal_id, (reserves.get(row.goal_id) ?? 0) + row.delta_cents);
      const restoredReserve = savingRows.filter(row => row.account_id === account).reduce((sum, row) => sum + Number(row.delta_cents), 0);
      const cash = await tx.get<{ total: number }>('SELECT COALESCE(a.starting_balance_cents,0) + COALESCE((SELECT SUM(' + CASH_MOVEMENT + ') FROM transactions t WHERE t.user_id=a.user_id AND t.account_id=a.id),0) AS total FROM accounts a WHERE a.id=? AND a.user_id=?', [account, owner]);
      if ([...reserves.values()].some(total => total < 0) || (restoredReserve > 0 && journal.some(row => !savedIds.has(row.id)) &&
          [...reserves.values()].reduce((sum, total) => sum + total, 0) > cash.total)) {
        throw new Error('The backup savings allocations conflict with this workspace’s available funds.');
      }
    }
  });
}

export async function ledgerCsv(owner: string) {
  const rows = await powerSync.getAll<HistoryRow & { spend: number; earned: number; cash: number }>(postingSelect.replace('SELECT t.*,',
    `SELECT t.*,CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END AS spend,
    CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END AS earned,
    CASE WHEN t.account_id IS NOT NULL THEN ${CASH_MOVEMENT} ELSE 0 END AS cash,`) + ' WHERE t.user_id = ? ORDER BY julianday(t.occurred_at)', [owner]);
  return [['Timestamp', 'Amount', 'Type', 'Account', 'Category', 'Note', 'Payment method', 'Tags', 'Transaction ID', 'Personal spending', 'Earned income', 'Account cash change'],
    ...rows.map(row => {
      const { text, fields } = readNote(row.note);
      const kind = fields['stmt-kind']?.[0] ?? (fields.reconcile ? 'adjustment' : fields.refund || fields['shared-refund'] ? 'refund'
        : fields['shared-settlement'] ? 'settlement' : fields['shared-personal'] || fields['shared-cash'] || fields.split || fields['friend-paid'] ? 'shared'
        : row.friend ? row.type === 'expense' ? 'loan' : 'settlement' : row.type);
      const amount = (row.type === 'expense' || row.type === 'transfer_out' ? -1 : 1) * row.amount_cents / 100;
      return [row.occurred_at, amount, kind, row.account_name, row.category_name, text, fields.method?.join('; '), fields.tag?.join('; '), row.id, row.spend/100, row.earned/100, row.cash/100];
    })].map(row => row.map(csvCell).join(',')).join('\r\n');
}
