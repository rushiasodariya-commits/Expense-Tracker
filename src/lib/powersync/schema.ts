import { column, Schema, Table } from '@powersync/web';
import { phaseThreeTables } from '../phaseThreeSchema';
import { statementImportEnabled } from '../statements/availability';

const userSettings = new Table({
  user_id: column.text,
  base_currency: column.text,
  has_seen_tutorial: column.integer,
  deleted_at: column.text,
  created_at: column.text
});

const accounts = new Table({
  user_id: column.text,
  name: column.text,
  starting_balance_cents: column.integer,
  is_hidden: column.integer,
  created_at: column.text
});

const categories = new Table({
  user_id: column.text,
  name: column.text,
  icon: column.text,
  is_default_uncategorized: column.integer,
  created_at: column.text
});

const debts = new Table({
  user_id: column.text,
  borrower_name: column.text,
  original_amount_cents: column.integer,
  balance_remaining_cents: column.integer,
  created_at: column.text,
  settled_at: column.text
});

const transactions = new Table({
  user_id: column.text,
  amount_cents: column.integer,
  type: column.text,
  occurred_at: column.text,
  account_id: column.text,
  category_id: column.text,
  debt_id: column.text,
  note: column.text,
  created_at: column.text
}, { trackPrevious: statementImportEnabled ? { columns: ['note'] } : false });

const subscriptions = new Table({
  user_id: column.text,
  name: column.text,
  amount_cents: column.integer,
  category_id: column.text,
  account_id: column.text,
  recurrence_interval: column.text,
  next_due_date: column.text,
  anchor_date: column.text,
  ended_at: column.text,
  is_active: column.integer,
  created_at: column.text
});

const budgets = new Table({
  user_id: column.text,
  name: column.text,
  target_amount_cents: column.integer,
  is_primary: column.integer,
  created_at: column.text
});

const budgetCategories = new Table({
  budget_id: column.text,
  category_id: column.text,
  modifier: column.real
});

const receiptPresets = new Table({
  user_id: column.text,
  vendor: column.text,
  amount_cents: column.integer,
  category_id: column.text,
  note: column.text,
  created_at: column.text
});

const transactionTrash = new Table({
  user_id: column.text,
  batch: column.text,
  deleted_at: column.text,
  payload: column.text,
}, { localOnly: true });

export const AppSchema = new Schema({
  ...phaseThreeTables,
  user_settings: userSettings,
  accounts,
  categories,
  debts,
  transactions,
  subscriptions,
  budgets,
  budget_categories: budgetCategories,
  receipt_presets: receiptPresets,
  transaction_trash: transactionTrash,
  workspace_owner: new Table({ user_id: column.text }, { localOnly: true }),
});

export type Database = (typeof AppSchema)['types'];
