import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { usePlanningAction } from '../lib/planning/usePlanningAction';
import { useAccounts } from '../lib/hooks/queries';
import { localDate, parseMinorUnits } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { adjustSavings, ownerRows, saveGoal, setArchived, undoSavings, type Goal, type Saving } from '../lib/planning/store';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';

const initial = () => ({ id: String(crypto.randomUUID()), name: '', target: '', date: '', account: '' });
export default function Savings() {
  const owner = useOwnerStore(state => state.owner);
  const masked = useOwnerPreferences().masked;
  const currency = useUIStore(state => state.currency);
  const action = usePlanningAction();
  const { data: accounts = [] } = useAccounts(true);
  const goals = useQuery({ queryKey: ['planning','goals',owner], queryFn: () => ownerRows<Goal>('savings_goals',owner) });
  const timeline = useQuery({ queryKey: ['planning','savings',owner], queryFn: () => ownerRows<Saving>('savings_activity',owner) });
  const [form, setForm] = useState<ReturnType<typeof initial>>();
  const [selected, setSelected] = useState('');
  const [move, setMove] = useState<{ direction: number; amount: string; account: string; other: string; note: string }>();
  const [correct, setCorrect] = useState<{ id: string; amount: string; undo: boolean }>();
  const operation = useRef('');
  const current = goals.data?.find(row => row.id === selected);
  const goalEvents = (timeline.data ?? []).filter(row => row.goal_id === selected).sort((a,b) => b.occurred_at.localeCompare(a.occurred_at));
  const reserved = goalEvents.reduce((sum,row) => sum + row.delta_cents,0);
  const money = (amount: number) => formatCurrency(amount,currency,true);
  const accountOptions = accounts.map(row => <option key={row.id} value={row.id}>{row.name}{row.is_hidden ? ' · Hidden' : ''}</option>);
  return <div className="phase-page">
    <header className="phase-between"><h1>Savings goals</h1><Link className="phase-link" to="/accounts">Accounts</Link></header>
    <p className="phase-muted mt-2">An earmark reserves existing cash. Choose a second account only when you are recording a real transfer. Home subtracts reserves on visible accounts from available funds.</p>
    <button className="phase-chip mt-3" disabled={masked} onClick={() => setForm(initial())}>New goal</button>
    {form && !masked && <form className="phase-card" onSubmit={e => {
      e.preventDefault(); const target = parseMinorUnits(form.target);
      if (!target) return;
      void action.run(async () => {
        await saveGoal(owner,form.id,{ name: form.name,target_cents:target,target_day:form.date || null,account_id:form.account || null });
        setSelected(form.id); setMove(undefined); setForm(undefined);
      },'Goal saved.');
    }}>
      <div className="phase-form-grid">
        <label>Goal name<input className="phase-field" required maxLength={100} value={form.name} onChange={e => setForm({...form,name:e.target.value})} /></label>
        <label>Target amount<input className="phase-field" required inputMode="decimal" value={form.target} onChange={e => setForm({...form,target:e.target.value})} /></label>
        <label>Target date<input className="phase-field" type="date" value={form.date} onChange={e => setForm({...form,date:e.target.value})} /></label>
        <label>Preferred savings account<select className="phase-field" value={form.account} onChange={e => setForm({...form,account:e.target.value})}>
          <option value="">Choose when reserving</option>{accountOptions}</select></label>
      </div>
      <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setForm(undefined)}>Cancel</button>
        <button className="phase-chip" disabled={action.busy || !parseMinorUnits(form.target)}>Save goal</button></div>
    </form>}
    <div className="phase-card">
      <h2>Goals</h2>
      {goals.isError ? <p role="alert">Goals could not be loaded.</p> : !goals.data?.length && <p className="phase-muted">No goals yet.</p>}
      {goals.data?.map(row => <button className="phase-chip mr-2 mt-2" key={row.id} aria-pressed={row.id === selected} onClick={() => {
        setSelected(row.id); setMove(undefined); setCorrect(undefined);
      }}>{row.name}{row.archived ? ' · Archived' : ''}</button>)}
    </div>
    {current && <section className="phase-card">
      <div className="phase-between"><h2>{current.name}</h2>{!masked && reserved >= current.target_cents && <span className="phase-positive">Target reached</span>}</div>
      {!!current.target_day && <p className="phase-muted">Target date {current.target_day}</p>}
      <p className="phase-list-line">Reserved {money(reserved)} of {money(current.target_cents)}</p>
      <p className="phase-list-line">Remaining {money(Math.max(0,current.target_cents - reserved))}</p>
      {!masked && <progress className="w-full" aria-label="Savings progress" max={current.target_cents} value={Math.min(current.target_cents,reserved)} />}
      <div className="phase-actions">
        <button className="phase-chip" disabled={masked} onClick={() => setForm({ id:current.id,name:current.name,target:(current.target_cents/100).toFixed(2),date:current.target_day ?? '',account:current.account_id ?? '' })}>Edit goal</button>
        <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(() => setArchived(owner,'savings_goals',current.id,!current.archived),
          current.archived ? 'Goal reopened.' : 'Goal archived. Its reserved funds stay allocated.')}>{current.archived ? 'Reopen goal' : 'Archive goal'}</button>
        {[1,-1].filter(direction => direction < 0 ? reserved > 0 : !current.archived).map(direction => <button key={direction} className="phase-chip" disabled={masked} onClick={() => {
          operation.current = crypto.randomUUID(); setMove({ direction, amount:'',account:current.account_id ?? '',other:'',note:'' }); setCorrect(undefined);
        }}>{direction > 0 ? 'Add contribution' : 'Withdraw from goal'}</button>)}
      </div>
      {move && !masked && <form className="phase-section" onSubmit={e => {
        e.preventDefault(); const amount = parseMinorUnits(move.amount);
        if (!amount) return;
        void action.run(async () => {
          await adjustSavings(owner,operation.current,{ goal_id:current.id,account_id:move.account,other_account_id:move.other || null,
            delta_cents:amount * move.direction,note:move.note || (move.direction > 0 ? 'Contribution' : 'Withdrawal') });
          setMove(undefined);
        },move.direction > 0 ? 'Contribution recorded.' : 'Withdrawal recorded.');
      }}>
        <div className="phase-form-grid">
          <label>Savings amount<input className="phase-field" required inputMode="decimal" value={move.amount} onChange={e => setMove({...move,amount:e.target.value})} /></label>
          <label>Reserve account<select className="phase-field" required value={move.account} onChange={e => setMove({...move,account:e.target.value,other:''})}>
            <option value="">Choose an account</option>{accountOptions}</select></label>
          <label>{move.direction > 0 ? 'Transfer from' : 'Transfer to'}<select className="phase-field" value={move.other} onChange={e => setMove({...move,other:e.target.value})}>
            <option value="">Earmark only · No bank transfer</option>{accounts.filter(row => row.id !== move.account).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>Note<input className="phase-field" maxLength={150} value={move.note} onChange={e => setMove({...move,note:e.target.value})} /></label>
        </div>
        <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setMove(undefined)}>Cancel</button>
          <button className="phase-chip" disabled={action.busy || !parseMinorUnits(move.amount)}>Confirm {move.direction > 0 ? 'contribution' : 'withdrawal'}</button></div>
      </form>}
      <h2 className="mt-4">Savings timeline</h2>
      {!goalEvents.length && <p className="phase-muted">No activity yet.</p>}
      {goalEvents.map(row => <div className="phase-list-line" key={row.id}>
        <p>{row.note} · {money(row.delta_cents)}</p>
        <p className="phase-muted">{localDate(new Date(row.occurred_at))} · {accounts.find(account => account.id === row.account_id)?.name} · {row.other_account_id ? 'Actual transfer' : 'Virtual earmark'}
          {goalEvents.some(next => next.reversal_of === row.id) && ' · Reversed'}</p>
        {!row.reversal_of && !goalEvents.some(next => next.reversal_of === row.id) && !masked && <div className="phase-actions">
          <button className="phase-chip" onClick={() => { setMove(undefined); setCorrect({id:row.id,amount:'',undo:true}); }}>Undo movement</button>
          <button className="phase-chip" onClick={() => { setMove(undefined); setCorrect({id:row.id,amount:(Math.abs(row.delta_cents)/100).toFixed(2),undo:false}); }}>Correct amount</button>
        </div>}
        {correct?.id === row.id && !masked && <form className="phase-actions" onSubmit={e => {
          e.preventDefault(); const amount = parseMinorUnits(correct.amount);
          if (!correct.undo && !amount) return;
          void action.run(async () => { await undoSavings(owner,row.id,correct.undo ? undefined : amount!); setCorrect(undefined); },'Savings correction recorded.');
        }}>
          {!correct.undo && <label>Corrected amount<input className="phase-field" required inputMode="decimal" value={correct.amount} onChange={e => setCorrect({...correct,amount:e.target.value})} /></label>}
          <button type="button" className="phase-chip" onClick={() => setCorrect(undefined)}>Cancel</button>
          <button className="phase-chip" disabled={action.busy}>Confirm {correct.undo ? 'undo' : 'correction'}</button>
        </form>}
      </div>)}
    </section>}
    {(action.status || timeline.isError) && <p role="status" className="phase-card">{action.status || 'Savings timeline could not be loaded.'}</p>}
  </div>;
}
