import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccounts } from '../lib/hooks/queries';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { powerSync } from '../lib/powersync/db';
import { repayLegacyBalance, saveSettlement } from '../lib/planning/splits';
import type { Direction, Obligation } from '../lib/splitObligations';
import { refreshLedger, type Posting } from '../lib/transactions';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';
import { useSmsPostingIds } from '../lib/upi/inbox';

export default function FriendSettlement({ owner, friend, direction, obligations, legacy, onClose }: {
  owner: string; friend: string; direction: Direction; obligations: Obligation[];
  legacy?: { id: string; outstanding: number }; onClose: (saved: boolean) => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [legacyAmount, setLegacyAmount] = useState('');
  const [account, setAccount] = useState('');
  const [day, setDay] = useState(localDate);
  const [notes, setNotes] = useState('');
  const [linked, setLinked] = useState('');
  const [searchImported, setSearchImported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const currency = useUIStore(state => state.currency);
  const accounts = useAccounts(true).data ?? [];
  const { data: smsPostingIds } = useSmsPostingIds(searchImported);
  const imports = useQuery({
    queryKey: ['transactions', 'settlement-imports', owner, direction, Array.from(smsPostingIds ?? []).slice(0, 100)],
    enabled: searchImported,
    queryFn: async () => {
      const known = [...(smsPostingIds ?? [])].slice(0, 100);
      const exact = known.length ? ' OR id IN (' + known.map(() => '?').join(',') + ')' : '';
      const rows = await powerSync.getAll<Posting>(
        "SELECT * FROM transactions WHERE user_id=? AND type=? AND account_id IS NOT NULL AND debt_id IS NULL AND (instr(note,'[sms-import:')>0 OR instr(note,'[payment-ref:')>0" +
        exact + ') ORDER BY julianday(occurred_at) DESC LIMIT 100', [owner, direction > 0 ? 'income' : 'expense', ...known]);
      return rows.filter(row => !Object.keys(readNote(row.note).fields).some(key => /^(shared-|stmt-|refund|reconcile|split|payment-split|subscription)/.test(key)));
    },
  });
  const allocations = obligations.flatMap(row => {
    const amount = parseMinorUnits(amounts[row.bill.id] ?? '');
    return amount ? [{ bill: row.bill.id, amount }] : [];
  });
  const total = legacy ? parseMinorUnits(legacyAmount) ?? 0 : allocations.reduce((sum, row) => sum + row.amount, 0);
  const outstanding = legacy?.outstanding ?? obligations.reduce((sum, row) => sum + row.amount - row.settled, 0);
  const invalid = legacy ? !!legacyAmount && (!total || total > outstanding) : obligations.some(row => {
    const value = amounts[row.bill.id];
    return value && (parseMinorUnits(value) === null || parseMinorUnits(value)! > row.amount - row.settled);
  });
  const selectedImport = imports.data?.find(row => row.id === linked);
  const money = (cents: number) => formatCurrency(cents, currency, true);
  return <form className="friend-repayment split-fields" onSubmit={async event => {
    event.preventDefault();
    if (busy || invalid || total <= 0 || total > outstanding) return;
    setBusy(true); setError('');
    try {
      if (legacy) await repayLegacyBalance(owner, { id, debt: legacy.id, amount: total, direction, day, account, notes });
      else await saveSettlement(owner, { id, friend, direction, day, notes, account, allocations, linkedPosting: linked || undefined,
        confirmedSms: !!linked && smsPostingIds?.has(linked) });
      await refreshLedger(client);
      onClose(true);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save this repayment.'); }
    finally { setBusy(false); }
  }}>
    <h3 tabIndex={-1} ref={heading}>{direction > 0 ? 'Receive repayment' : 'Make a repayment'}</h3>
    <dl className="friend-amounts" aria-live="polite">
      <div><dt>Outstanding</dt><dd>{money(outstanding)}</dd></div>
      <div><dt>Repayment</dt><dd className={direction > 0 ? 'phase-positive' : 'phase-negative'}>{invalid ? '—' : money(total)}</dd></div>
      <div><dt>Remaining</dt><dd>{invalid ? '—' : money(outstanding - total)}</dd></div>
    </dl>
    <div className="phase-between"><p className="phase-muted">{legacy ? 'Enter a partial or full payment.' : 'Enter amounts for the bills being settled.'}</p>
      <button type="button" className="phase-link" onClick={() => legacy ? setLegacyAmount((outstanding / 100).toFixed(2)) :
        setAmounts(Object.fromEntries(obligations.map(row => [row.bill.id, ((row.amount - row.settled) / 100).toFixed(2)])))}>Fill full amount</button>
    </div>
    {legacy ? <label>Amount<input className="phase-field" placeholder="0.00" inputMode="decimal" value={legacyAmount} onChange={event => setLegacyAmount(event.target.value)} /></label> :
      obligations.map(row => <label key={row.bill.id} className="split-share">
        <span>{row.bill.entry.title}<small className="phase-muted split-tx-share">{money(row.amount - row.settled)} outstanding</small></span>
        <input className="phase-field" placeholder="0.00" inputMode="decimal" value={amounts[row.bill.id] ?? ''} onChange={event => setAmounts({ ...amounts, [row.bill.id]: event.target.value })} />
      </label>)}
    {invalid && <p className="phase-negative" role="status">Enter positive amounts within each outstanding balance.</p>}
    {!legacy && <label className="split-toggle"><input type="checkbox" checked={searchImported} onChange={event => {
      setSearchImported(event.target.checked); setLinked('');
    }} /> Link an existing imported payment</label>}
    {!legacy && searchImported && <label>Imported payment<select className="phase-field" required value={linked} onChange={event => {
      const posting = imports.data?.find(row => row.id === event.target.value);
      setLinked(event.target.value);
      if (posting) { setAccount(posting.account_id ?? ''); setDay(localDate(new Date(posting.occurred_at))); }
    }}>
      <option value="">{imports.isPending ? 'Loading payments…' : imports.isError ? 'Could not load payments' :
        !imports.data?.length ? 'No eligible payments' : 'Choose a payment'}</option>
      {imports.data?.map(row => <option key={row.id} value={row.id}>{localDate(new Date(row.occurred_at))} · {readNote(row.note).text} · {money(row.amount_cents)}</option>)}
    </select></label>}
    <label>Payment account<select className="phase-field" value={account} onChange={event => setAccount(event.target.value)} required disabled={!!linked}>
      <option value="">Choose an account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>
    <label>Payment date<input className="phase-field" type="date" max={localDate()} required value={day} disabled={!!linked} onChange={event => setDay(event.target.value)} /></label>
    <label>Notes (optional)<input className="phase-field" value={notes} maxLength={500} onChange={event => setNotes(event.target.value)} /></label>
    {selectedImport && selectedImport.amount_cents !== total && <p className="phase-negative" role="status">Allocate exactly {money(selectedImport.amount_cents)} for this payment.</p>}
    {error && <p className="phase-negative" role="alert">{error}</p>}
    <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => onClose(false)} disabled={busy}>Cancel</button>
      <button className="phase-save" disabled={busy || !account || !total || total > outstanding || !!invalid ||
        searchImported && (!selectedImport || selectedImport.amount_cents !== total)}>{busy ? 'Saving…' : 'Confirm repayment'}</button></div>
  </form>;
}
