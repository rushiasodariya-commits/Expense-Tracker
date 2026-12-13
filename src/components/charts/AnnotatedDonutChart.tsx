import { useState } from 'react';
import { Pie } from '@visx/shape';
import { ChartPie, PanelsTopLeft } from 'lucide-react';
import { formatCurrency } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import type { ChartCategory } from './categoryColors';
import TreemapChart from './TreemapChart';

export default function AnnotatedDonutChart({ data }: { data: ChartCategory[] }) {
  const currency = useUIStore(state => state.currency);
  const [map, setMap] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const positive = data.filter(row => row.total > 0);
  const refunds = data.filter(row => row.total < 0);
  const total = positive.reduce((sum, row) => sum + row.total, 0);
  const active = positive.find(row => row.id === (hovered ?? selected));
  const amount = formatCurrency(active?.total ?? total, currency);
  const pct = (value: number) => (value / total * 100).toFixed(1) + '%';
  const toggle = (id: string) => setSelected(prev => prev === id ? null : id);

  return <section className="category-distribution">
    <div className="phase-between">
      <h2>{map ? 'Spend map' : 'By category'}</h2>
      {total > 0 && <button className="insight-action" onClick={() => setMap(!map)}>
        {map ? <><ChartPie size={16} aria-hidden="true" />Donut</> : <><PanelsTopLeft size={16} aria-hidden="true" />Spend map</>}
      </button>}
    </div>
    {total > 0 ? <>
      {map ? <TreemapChart data={positive} active={active} toggle={toggle} hover={setHovered} />
        : <div className="spend-ring">
          <svg viewBox="-105 -105 210 210" aria-hidden="true">
            <Pie<ChartCategory> data={positive} pieValue={d => d.total} outerRadius={99} innerRadius={80}
              padAngle={positive.length === 1 ? 0 : Math.min(.015, .75 / positive.length)} cornerRadius={1.5}>
              {pie => pie.arcs.map(arc => <path key={arc.data.id} d={pie.path(arc) || ''}
                fill={arc.data.color} opacity={active && active.id !== arc.data.id ? .35 : 1}
                onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(arc.data.id); }}
                onPointerLeave={() => setHovered(null)} onClick={() => toggle(arc.data.id)} />)}
            </Pie>
          </svg>
          <div className="ring-total">
            <span>{active?.name ?? (refunds.length ? 'Positive totals' : 'Net spending')}</span>
            <strong style={{ fontSize: Math.min(22, 220 / amount.length) }}>{amount}</strong>
            {active && <small>{pct(active.total)}</small>}
          </div>
        </div>}
      {refunds.length > 0 && <p className="phase-muted">Shares cover categories with positive net spending. Net refunds appear below.</p>}
      <ul className="category-list">
        {positive.map(row => <li key={row.id}>
          <button type="button" aria-pressed={selected === row.id} data-active={active?.id === row.id}
            onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(row.id); }}
            onPointerLeave={() => setHovered(null)} onClick={() => toggle(row.id)}>
            <i aria-hidden="true" style={{ background: row.color }} />
            <span>{row.name}</span>
            <span className="phase-muted">{pct(row.total)}</span>
            <strong>{formatCurrency(row.total, currency)}</strong>
          </button>
        </li>)}
      </ul>
    </> : <p className="phase-muted">No positive category spending this period.</p>}
    {data.filter(row => row.total <= 0).map(row => <p className="phase-between phase-list-line" key={row.id}>
      <span>{row.name}</span><span>{row.total < 0 && 'Net refund '}{formatCurrency(-row.total, currency)}</span>
    </p>)}
    {!!refunds.length && <p className="phase-between phase-list-line"><strong>Net spending</strong>
      <strong>{formatCurrency(total + refunds.reduce((sum, row) => sum + row.total, 0), currency)}</strong></p>}
  </section>;
}
