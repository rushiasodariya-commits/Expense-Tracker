import { useState } from 'react';
import { LinePath } from '@visx/shape';
import { scaleLinear } from '@visx/scale';
import { ParentSize } from '@visx/responsive';
import type { TrendPoint } from '../../lib/hooks/useAnalyticsData';
import { formatCurrency } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import type { ChartCategory } from './categoryColors';

const axisAmount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });

export default function DetailedAreaChart({ data, compare }: { data: TrendPoint[]; compare: ChartCategory[] }) {
  const currency = useUIStore(state => state.currency);
  const [selected, setSelected] = useState<number | null>(null);
  if (!data.length) return <p className="phase-muted">No daily data.</p>;
  const last = data.length - 1;
  const index = Math.min(last, selected ?? last);
  const point = data[index];
  const series = compare.length ? compare.map(row => ({
    id: row.id, color: row.color, name: row.name,
    amount: (day: TrendPoint) => day.amounts.get(row.id) ?? 0,
  })) : [{ id: 'total', color: 'var(--color-p-primary)', name: 'Net spending', amount: (day: TrendPoint) => day.total }];
  const money = (value: number) => formatCurrency(value, currency, true);
  const reading = series.map(item => item.name + ' ' + money(item.amount(point))).join(', ');
  let min = 0, max = 0;
  for (const day of data) for (const item of series) {
    const value = item.amount(day);
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const y = scaleLinear({ domain: [min, max || (min === 0 ? 100 : 0)], range: [160, 16], nice: 4 });
  const ticks = y.ticks(4).filter(Number.isInteger);
  const tickLabel = (value: number) => currency + axisAmount.format(value / 100);
  const left = Math.max(...ticks.map(value => tickLabel(value).length)) * 7 + 12;
  return <div className="daily-chart">
    <div className="daily-readout">
      <strong>{point.label}</strong>
      <div>{series.map(item => <span key={item.id}>
        {compare.length > 0 && <><i className="report-dot" style={{ background: item.color }} />{item.name} </>}
        {money(item.amount(point))}
      </span>)}</div>
    </div>
    <div className="daily-plot">
      <ParentSize>{({ width }) => {
        if (width < left + 10) return null;
        const end = width - 8;
        const x = (i: number) => last ? left + (end - left) * i / last : (left + end) / 2;
        const intervals = Math.min(last, Math.max(1, Math.floor((end - left) / 78)));
        const positions = Array.from({ length: intervals + 1 }, (_, i) => intervals ? Math.round(i * last / intervals) : 0);
        return <svg width={width} height={190} tabIndex={0} role="slider" aria-label="Day of spending"
          aria-valuemin={1} aria-valuemax={data.length} aria-valuenow={index + 1} aria-valuetext={point.label + ', ' + reading}
          onKeyDown={event => {
            const keys: Record<string, number> = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, Home: 0, End: last };
            if (Object.hasOwn(keys, event.key)) {
              event.preventDefault();
              setSelected(Math.min(last, Math.max(0, keys[event.key])));
            }
          }}
          onPointerMove={event => {
            const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
            setSelected(Math.max(0, Math.min(last, Math.round((px - left) / (end - left) * last))));
          }}
          onPointerDown={event => {
            const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
            setSelected(Math.max(0, Math.min(last, Math.round((px - left) / (end - left) * last))));
          }}>
          {ticks.map(value => <g key={value}>
            <line x1={left} x2={end} y1={y(value)} y2={y(value)} stroke="var(--color-p-outline)" strokeDasharray={value ? '2 3' : undefined} />
            <text textAnchor="end" x={left - 8} y={y(value) + 4}>{tickLabel(value)}</text>
          </g>)}
          {positions.map(i => <text key={i} y={182} x={x(i)} textAnchor={i === 0 && last ? 'start' : i === last && last ? 'end' : 'middle'}>
            {data[i].label}
          </text>)}
          <line x1={x(index)} x2={x(index)} y1={16} y2={160} stroke="var(--color-p-text-sub)" strokeDasharray="3 4" />
          {series.map((item, order) => <g key={item.id}>
            <LinePath data={data} x={(_, i) => x(i)} y={day => y(item.amount(day))}
              stroke={item.color} strokeWidth={2.2} strokeLinejoin="round" strokeDasharray={order % 2 ? '5 3' : undefined} />
            <circle cx={x(index)} cy={y(item.amount(point))} r={4} fill={item.color} stroke="var(--color-p-bg)" strokeWidth={1.5} />
          </g>)}
        </svg>;
      }}</ParentSize>
    </div>
  </div>;
}
