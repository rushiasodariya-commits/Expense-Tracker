import { column, Table } from '@powersync/web';

export const phaseThreeFields = {
  friends: { user_id: 'text', name: 'text', created_at: 'text' },
  events: { user_id: 'text', name: 'text', start_day: 'text', end_day: 'text', budget_cents: 'integer', participants: 'text', categories: 'text', tags: 'text', archived: 'integer', created_at: 'text' },
  event_links: { user_id: 'text', event_id: 'text', transaction_id: 'text' },
  friend_legacy_links: { user_id: 'text', friend_id: 'text', debt_id: 'text' },
  shared_activity: { user_id: 'text', occurred_at: 'text', payload: 'text' },
  savings_goals: { user_id: 'text', name: 'text', target_cents: 'integer', target_day: 'text', account_id: 'text', archived: 'integer', created_at: 'text' },
  savings_activity: { user_id: 'text', goal_id: 'text', account_id: 'text', delta_cents: 'integer', other_account_id: 'text', reversal_of: 'text', note: 'text', occurred_at: 'text' },
  receipts: { user_id: 'text', transaction_id: 'text', name: 'text', mime: 'text', size: 'integer', uploaded: 'integer', removed: 'integer', created_at: 'text' },
  receipt_files: { user_id: 'text', content: 'text' },
} as const;

export const phaseThreeTables = Object.fromEntries(Object.entries(phaseThreeFields).map(([name, fields]) => [
  name, new Table(Object.fromEntries(Object.entries(fields).map(([key, kind]) => [key, column[kind]])), { localOnly: name === 'receipt_files' }),
]));
