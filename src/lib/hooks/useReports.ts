import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { useOwnerStore } from '../ownerPreferences';
import { readReport, type Period } from '../reporting';
import type { Subscription } from '../automationStore';

export function useReport(period: Period | undefined, previous?: Period, enabled = true) {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({ queryKey: ['analytics', 'report', owner, period, previous], enabled: !!owner && !!period && enabled,
    queryFn: () => powerSync.readTransaction(tx => readReport(tx, owner, period!, previous)) });
}

export function useReportSubscriptions(enabled = true) {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({ queryKey: ['subscriptions', 'report', owner], enabled: !!owner && enabled,
    queryFn: () => powerSync.getAll<Subscription>('SELECT * FROM subscriptions WHERE user_id=? AND is_active=1 AND ended_at IS NULL', [owner]) });
}
