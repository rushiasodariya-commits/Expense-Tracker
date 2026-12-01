import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { reportMonth, type Period, type Report } from '../lib/reporting';
import { calendarMonth } from '../lib/planning/calendar';

type Money = (amount: number) => string;
const monthLabel = (month: string) => new Date(month + '-01T12:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function Breakdown({ title, items, missing, missingLabel, empty, money, colors }: { title: string; items: Report['categories']; missing?: number; missingLabel?: string; empty: string; money: Money; colors?: Record<string, string> }) {
  const [expanded, setExpanded] = useState(false);
  const max = items.reduce((largest, row) => Math.max(largest, Math.abs(row.total)), 1);
  return <section className="phase-card">
    <h2>{title}</h2>
    {items.length ? <ul className="report-bar-list">{items.slice(0, expanded ? items.length : 8).map(row => <li key={row.id}>
      <div className="phase-between"><span>{row.name}</span><span className="phase-money">{money(row.total)}</span></div>
      <div className="report-track" aria-hidden="true"><span className={row.total < 0 ? 'refund' : ''} style={{ width: `${Math.abs(row.total) / max * 100}%`, backgroundColor: colors?.[row.id] }} /></div>
    </li>)}</ul> : <p className="phase-muted">{empty}</p>}
    {items.length > 8 && <button className="phase-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer' : 'Show all ' + items.length}</button>}
    {!!missing && !!items.length && <p className="phase-muted mt-2">{missingLabel} · {money(missing)}</p>}
  </section>;
}

export function MonthlyFlow({ report, period, cash, money }: { report: Report; period: Period; cash: boolean; money: Money }) {
  const [expanded, setExpanded] = useState(false);
  const first = (report.start ?? period.end).slice(0, 7);
  const last = period.end.slice(0, 7);
  const recent = reportMonth(last, -11);
  const mapped = new Map(report.months.map(month => [month.month, month]));
  const months = expanded ? report.months.map(row => row.month) : [];
  if (!expanded) for (let month = first > recent ? first : recent; month <= last; month = reportMonth(month, 1)) months.push(month);
  const rows = months.map(month => {
    const data = mapped.get(month);
    return { month, received: data ? cash ? data.cashIn + data.transferIn : data.income : 0,
      spent: data ? cash ? data.cashOut + data.transferOut : data.spend : 0 };
  });
  const maximum = rows.reduce((largest, row) => Math.max(largest, Math.abs(row.received), Math.abs(row.spent)), 1);
  const incoming = cash ? 'Cash received' : 'Earned income';
  const outgoing = cash ? 'Cash paid' : 'Personal spending';
  return <section className="phase-card report-wide">
    <h2>{cash ? 'Monthly cash flow' : 'Monthly income and spending'}</h2>
    <p className="report-legend"><span><i className="report-dot" aria-hidden="true" />{incoming}</span><span><i className="report-dot secondary" aria-hidden="true" />{outgoing}</span></p>
    <ul className="report-month-list">{rows.map(row => <li key={row.month} tabIndex={0}
      title={`${monthLabel(row.month)} · ${incoming} ${money(row.received)} · ${outgoing} ${money(row.spent)}`}>
      <strong>{monthLabel(row.month)}</strong>
      <div className="report-track" aria-hidden="true"><span style={{ width: `${Math.abs(row.received) / maximum * 100}%` }} /></div>
      <div className="report-track" aria-hidden="true"><span className={row.spent < 0 ? 'secondary refund' : 'secondary'} style={{ width: `${Math.abs(row.spent) / maximum * 100}%` }} /></div>
      <span className="phase-muted"><span className="sr-only">{incoming} </span>{money(row.received)}<span aria-hidden="true"> · </span><span className="sr-only">{outgoing} </span>{money(row.spent)}{row.spent < 0 && ' · Net refund'}</span>
    </li>)}</ul>
    {first < recent && <button className="phase-link mt-2" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show latest 12 months' : 'Show all months with activity'}</button>}
  </section>;
}

export function ReportHeatmap({ report, period, money }: { report: Report; period: Period; money: Money }) {
  const [chosenMonth, setChosenMonth] = useState('');
  const [selected, setSelected] = useState('');
  const first = report.start ?? period.end;
  const lastMonth = period.end.slice(0, 7);
  const firstMonth = first.slice(0, 7);
  const month = chosenMonth >= firstMonth && chosenMonth <= lastMonth ? chosenMonth : lastMonth;
  const { offset, count } = calendarMonth(month);
  const totals = new Map(report.days.filter(item => item.day.startsWith(month)).map(item => [item.day, item.spend]));
  const max = Math.max(1, ...totals.values());
  const selectedDay = selected.startsWith(month) && selected >= first && selected <= period.end ? selected : month === lastMonth ? period.end : month === firstMonth ? first : month + '-01';
  return <section className="phase-card">
    <div className="phase-between"><h2>Spending heatmap</h2><Link className="phase-link" to="/calendar">Expense calendar</Link></div>
    <div className="phase-between mt-2">
      <button className="phase-chip" disabled={month <= firstMonth} aria-label="Previous heatmap month" onClick={() => setChosenMonth(reportMonth(month, -1))}><ChevronLeft size={17} /></button>
      <strong>{monthLabel(month)}</strong>
      <button className="phase-chip" disabled={month >= lastMonth} aria-label="Next heatmap month" onClick={() => setChosenMonth(reportMonth(month, 1))}><ChevronRight size={17} /></button>
    </div>
    <div className="calendar-grid report-heatmap">
      {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => <span className="phase-muted text-center" key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, i) => <span key={'offset' + i} aria-hidden="true" />)}
      {Array.from({ length: count }, (_, index) => {
        const day = month + '-' + String(index + 1).padStart(2, '0');
        const value = totals.get(day) ?? 0;
        const enabled = day >= first && day <= period.end;
        return <button type="button" key={day} className="phase-chip calendar-day" aria-pressed={selectedDay === day} disabled={!enabled}
          aria-label={day + (enabled ? ', net spending ' + money(value) : ', outside report period')}
          title={enabled ? `${day} · ${money(value)}` : undefined} style={value > 0 ? { background: `color-mix(in srgb, var(--color-p-primary) ${10 + Math.ceil(value / max * 32)}%, var(--color-p-surface))` } : undefined}
          onClick={() => setSelected(day)}>{index + 1}{value !== 0 && <span aria-hidden="true">{value < 0 ? '↩' : '•'}</span>}</button>;
      })}
    </div>
    <p className="phase-muted mt-2">Brighter mint marks higher net spending this month. ↩ marks a net refund.</p>
    <div className="phase-between phase-list-line" aria-live="polite"><span>{selectedDay} · {money(totals.get(selectedDay) ?? 0)}</span><Link className="phase-link" to={'/history?day=' + selectedDay}>Open day in History</Link></div>
  </section>;
}
