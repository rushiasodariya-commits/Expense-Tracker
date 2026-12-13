import './insights.css';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { localDate } from '../lib/ledger';
import { calendarMonth, dailyLedgerTotals } from '../lib/planning/calendar';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';

export default function ExpenseCalendar() {
  const owner = useOwnerStore(state => state.owner);
  const masked = useOwnerPreferences().masked;
  const currency = useUIStore(state => state.currency);
  const today = localDate();
  const [month, setMonth] = useState(today.slice(0,7));
  const [selected, setSelected] = useState(today);
  const [showIncome, setShowIncome] = useState(false);
  const { first, shift, count, offset } = calendarMonth(month);
  const data = useQuery({
    queryKey: ['transactions','calendar',owner,month],
    queryFn: () => dailyLedgerTotals(owner, month),
  });
  const days = new Map(data.data?.map(row => [row.day,showIncome ? row.income : row.spent]));
  const maximum = Math.max(0,...days.values());
  const total = [...days.values()].reduce((sum,value) => sum+value,0);
  const divisor = month === today.slice(0,7) ? Number(today.slice(8)) : count;
  const money = (amount:number) => formatCurrency(amount,currency,true);
  function changeMonth(direction:number) {
    const next=shift(direction);
    setMonth(next); setSelected(next===today.slice(0,7) ? today : next+'-01');
  }
  return <div className="phase-page expense-calendar">
    <header className="phase-between"><h1>Expense calendar</h1><Link className="phase-link" to="/analytics">Insights</Link></header>
    <section className="calendar-view">
      <div className="phase-between"><button aria-label="Previous month" className="phase-icon-button" onClick={() => changeMonth(-1)}><ChevronLeft size={19} /></button>
        <h2>{first.toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}</h2>
        <button aria-label="Next month" className="phase-icon-button" disabled={month >= today.slice(0,7)} onClick={() => changeMonth(1)}><ChevronRight size={19} /></button></div>
      <label className="phase-link"><input type="checkbox" checked={showIncome} onChange={e=>setShowIncome(e.target.checked)} /> Show earned income</label>
      <div className="calendar-grid">
        {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=><span className="phase-muted text-center" key={day}>{day}</span>)}
        {Array.from({length:offset},(_,index)=><span key={'empty'+index} aria-hidden="true" />)}
        {Array.from({length:count},(_,index)=>{
          const day=month+'-'+String(index+1).padStart(2,'0');
          const value=days.get(day) ?? 0;
          const intensity=!masked && value>0 && maximum ? 9+Math.round(value/maximum*25) : 0;
          return <button key={day} aria-pressed={day===selected} className="phase-chip calendar-day"
            style={intensity ? { background:'color-mix(in srgb, var(--color-p-primary) '+intensity+'%, var(--color-p-surface))' } : undefined}
            aria-label={day+(masked ? '' : ', '+ (showIncome?'income ':'personal spending ')+money(value))} onClick={()=>setSelected(day)}>{index+1}{!masked&&value!==0&&<span aria-hidden="true">{value<0?'↩':'•'}</span>}</button>;
        })}
      </div>
      {data.isError && <p role="alert">Calendar totals could not be loaded.</p>}
      <dl className="mt-3">
        <div className="phase-between phase-list-line"><dt>Month total</dt><dd>{data.isPending ? 'Loading…' : money(total)}</dd></div>
        <div className="phase-between phase-list-line"><dt>Daily average ({divisor} days)</dt><dd>{data.isPending ? 'Loading…' : money(Math.round(total/divisor))}</dd></div>
        <div className="phase-between phase-list-line"><dt>{selected}</dt><dd>{data.isPending ? 'Loading…' : money(days.get(selected) ?? 0)}</dd></div>
      </dl>
      <Link className="phase-link" to={'/history?day='+selected}>Open this day in History</Link>
    </section>
  </div>;
}
