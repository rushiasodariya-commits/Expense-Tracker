import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { powerSync } from '../lib/powersync/db';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';

export default function SavingsWidget() {
  const { masked } = useOwnerPreferences();
  const owner = useOwnerStore(state => state.owner);
  const currency = useUIStore(state => state.currency);
  const goals = useQuery({ queryKey: ['planning', 'home-savings', owner], enabled: !!owner && !masked,
    queryFn: () => powerSync.getAll<{ id: string; name: string; target: number; reserved: number }>(`SELECT g.id,g.name,g.target_cents AS target,
      COALESCE(SUM(s.delta_cents),0) AS reserved FROM savings_goals g LEFT JOIN savings_activity s ON s.goal_id=g.id AND s.user_id=g.user_id
      WHERE g.user_id=? AND g.archived=0 GROUP BY g.id ORDER BY g.created_at DESC,g.id LIMIT 3`, [owner]) });
  return <section className="phase-card report-insights" aria-label="Savings goals">
    <div className="phase-between"><h2>Savings goals</h2><Link className="phase-link" to="/savings">Manage goals</Link></div>
    {masked ? <p className="phase-muted">Amounts hidden.</p> : goals.isPending ? <p role="status">Loading savings goals…</p>
      : goals.isError ? <p role="alert">Could not load savings goals. <button className="phase-link" onClick={() => void goals.refetch()}>Retry</button></p>
      : !goals.data.length ? <p className="phase-muted">No open savings goals.</p>
      : <ul>{goals.data.map(row => <li className="phase-between phase-list-line" key={row.id}><span>{row.name}</span>
        <span>{formatCurrency(row.reserved, currency, true)} of {formatCurrency(row.target, currency, true)}</span></li>)}</ul>}
  </section>;
}
