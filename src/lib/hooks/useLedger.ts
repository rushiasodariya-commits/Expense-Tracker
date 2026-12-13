import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { groupPostings, postingSelect, type HistoryRow } from '../transactions';
import { readNote } from '../ledger';
import { friendLedger, sharedActivity } from '../planning/store';
import { useOwnerStore } from '../ownerPreferences';
import { outstandingByBill } from '../splitObligations';

const descending = ' ORDER BY julianday(t.occurred_at) DESC, t.id';

export function useRecentGroups() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: ['transactions', 'phase-recent', owner],
    queryFn: () => powerSync.readTransaction(async tx => {
      const recent = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=?' + descending + ' LIMIT 100', [owner]);
      const activity = await sharedActivity(tx, owner);
      const entries = new Map(activity.map(row => [row.id, row.entry]));
      const outstanding = outstandingByBill(activity);
      const previews = groupPostings(recent, entries, outstanding);
      const groups = await Promise.all(previews.slice(0, 6).map(async preview => {
        if (preview.id.startsWith('row:')) return preview;
        const [kind, id] = preview.id.split(':', 2);
        if (kind === 'planning' || kind === 'planning-settlement') {
          const rows = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND (instr(t.note,?)>0 OR instr(t.note,?)>0 OR instr(t.note,?)>0 OR instr(t.note,?)>0)' + descending,
            [preview.representative.user_id, ...['shared-personal','shared-cash','shared-refund','shared-settlement'].map(field => '[' + field + ':' + id + ']')]);
          return groupPostings(rows, entries, outstanding).find(group => group.id === preview.id) ?? preview;
        }
        const field = kind === 'shared' ? 'split' : kind === 'payment' ? 'payment-split' : 'transfer';
        const legacy = kind !== 'shared' && !readNote(preview.representative.note).fields[field];
        const filter = legacy ? 't.debt_id=?' : 'instr(t.note,?)>0';
        const rows = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND ' + filter + descending,
          [preview.representative.user_id, legacy ? id : '[' + field + ':' + id + ']']);
        return groupPostings(rows).find(group => group.id === preview.id) ?? preview;
      }));
      return {
        groups,
        merchantSuggestions: previews.filter(group => group.type === 'Expense' && group.title !== 'Expense').map(group => group.title),
        categories: [...new Set(recent.filter(row => row.type === 'expense').map(row => row.category_id ?? ''))],
      };
    }),
  });
}

export function useFriends() {
  const directory = useFriendLedger();
  return { ...directory, data: directory.data?.balances };
}

export function useFriendLedger() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: ['planning', 'friend-ledger', owner],
    queryFn: () => powerSync.readTransaction(tx => friendLedger(tx, owner)),
    enabled: !!owner,
  });
}
