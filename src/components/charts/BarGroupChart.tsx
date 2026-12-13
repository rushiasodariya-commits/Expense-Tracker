import { useState } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency } from '../../lib/utils';
import type { TrendPoint } from '../../lib/hooks/useAnalyticsData';
import type { ChartCategory } from './categoryColors';

export default function BarGroupChart({ data, categories, compare }: {
  data: TrendPoint[]; categories: ChartCategory[]; compare: ChartCategory[];
}) {
  const currency = useUIStore(state => state.currency);
  const money = (value: number) => formatCurrency(value, currency, true);
  const [expanded, setExpanded] = useState(false);
  const keys = compare.length ? compare : categories;
  const rows = data.map(week => {
    const groups = keys.map(item => ({ ...item, amount: week.amounts.get(item.id) ?? 0 }));
    const total = compare.length ? groups.reduce((sum, row) => sum + row.amount, 0) : week.total;
    return { ...week, groups, total };
  });
  const max = rows.reduce((peak, row) => Math.max(peak, Math.abs(row.total)), 1);
  const maxGroup = rows.reduce((peak, row) => row.groups.reduce((largest, item) => Math.max(largest, Math.abs(item.amount)), peak), 1);
  return <>
    <p className="phase-muted">{compare.length ? 'Selected categories' : 'Net spending'} · expand a week for category amounts</p>
    <ul className="weekly-spend">
      {(expanded ? rows : rows.slice(-6)).map(row => <li key={row.date}>
        <details>
          <summary>
            <span className="weekly-row">
              <span>{row.label}</span>
              <span className="report-track" aria-hidden="true"><span className={row.total < 0 ? 'refund' : ''} style={{ width: Math.abs(row.total) / max * 100 + '%' }} /></span>
              <strong>{money(row.total)}</strong>
            </span>
          </summary>
          <ul>{row.groups.map(item => <li key={item.id} className="weekly-row">
            <span>{item.name}</span>
            <span className="report-track" aria-hidden="true"><span className={item.amount < 0 ? 'refund' : ''} style={{ backgroundColor: item.color, width: Math.abs(item.amount) / maxGroup * 100 + '%' }} /></span>
            <span>{money(item.amount)}</span>
          </li>)}</ul>
        </details>
      </li>)}
    </ul>
    {rows.length > 6 && <button className="insight-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show latest six weeks' : 'Show all ' + rows.length + ' weeks'}
    </button>}
  </>;
}
