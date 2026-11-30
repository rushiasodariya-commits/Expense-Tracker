import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { groupPostings, postingSelect, type HistoryRow } from '../transactions';
import { readNote } from '../ledger';
import { friendLedger } from '../planning/store';
import { useOwnerStore } from '../ownerPreferences';

const descending = ' ORDER BY julianday(t.occurred_at) DESC, t.id';

export function useRecentGroups() {
  return useQuery({
    queryKey: ['transactions', 'phase-recent'],
    queryFn: () => powerSync.readTransaction(async tx => {
      const recent = await tx.getAll<HistoryRow>(postingSelect + descending + ' LIMIT 100');
      const previews = groupPostings(recent);
      const groups = await Promise.all(previews.slice(0, 3).map(async preview => {
        if (preview.id.startsWith('row:')) return preview;
        const [kind, id] = preview.id.split(':', 2);
        if (kind === 'planning' || kind === 'planning-settlement') {
          const rows = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND (instr(t.note,?)>0 OR instr(t.note,?)>0 OR instr(t.note,?)>0 OR instr(t.note,?)>0)' + descending,
            [preview.representative.user_id, ...['shared-personal','shared-cash','shared-refund','shared-settlement'].map(field => '[' + field + ':' + id + ']')]);
          return groupPostings(rows).find(group => group.id === preview.id) ?? preview;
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
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: ['debts', 'dashboard', owner],
    queryFn: () => powerSync.readTransaction(async tx => (await friendLedger(tx, owner)).balances),
  });
}
