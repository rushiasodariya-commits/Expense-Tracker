import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccounts, useCategories, useReceiptPresets } from '../lib/hooks/queries';
import { containsVerification, normalizeMerchant, parseMessage, validDay, type Flow } from '../lib/automation';
import { insertReceipt, prepareReceipt } from '../lib/planning/receipts';
import { buildPayment, confirmImports, duplicateFor } from '../lib/automationStore';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { powerSync } from '../lib/powersync/db';
import { isRefundablePosting, refreshLedger, type Posting } from '../lib/transactions';
import { setSharedInbox, sharedInboxOwner, takeShare } from '../lib/shareInbox';
import { statementImportEnabled } from '../lib/statements/availability';
import { useUIStore } from '../stores/useUIStore';

const blank = { amount: '', type: '' as Flow | '', merchant: '', day: '', time: '12:00', account: '', category: '', note: '', ref: '', method: '', refundId: '' };
type Draft = typeof blank;
const label = (value: string) => value.replaceAll('-', ' ');
export default function Automation() {
  const owner = useOwnerStore(state => state.owner);
  const update = useOwnerStore(state => state.update);
  const currency = useUIStore(state => state.currency);
  const { masked, merchantRules = {}, bankAccounts = {} } = useOwnerPreferences();
  const [params, setParams] = useSearchParams();
  const { data: accounts = [] } = useAccounts(true);
  const { data: categories = [] } = useCategories();
  const { data: presets = [] } = useReceiptPresets();
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [accountTail, setAccountTail] = useState('');
  const [warning, setWarning] = useState('');
  const [status, setStatus] = useState('');
  const [rememberMerchant, setRememberMerchant] = useState(false);
  const [rememberAccount, setRememberAccount] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [image, setImage] = useState<File>();
  const [keepImage, setKeepImage] = useState(false);
  const [alias, setAlias] = useState('');
  const [mappedCategory, setMappedCategory] = useState('');
  const [mappedTail, setMappedTail] = useState('');
  const [mappedAccount, setMappedAccount] = useState('');
  const id = useRef('');
  const saving = useRef(false);
  const taken = useRef('');
  const client = useQueryClient();

  async function scan(file: File) {
    if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || file.size > 8000000) { setStatus('Select a PNG, JPEG or WebP image under 8 MB.'); return; }
    setDraft(undefined);
    setStatus('');
    setBusy(true);
    try {
      const { scanReceiptImage } = await import('../lib/ocr/receiptScanner');
      const result = await scanReceiptImage(file, presets);
      preview(result.rawText, result);
      if (!containsVerification(result.rawText)) setImage(file);
    } catch { setStatus('The screenshot could not be read. Paste the payment message or enter the details manually.'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if ('caches' in window) void sharedInboxOwner().then(value => setSharing(value === owner)).catch(() => {});
  }, [owner]);
  useEffect(() => {
    const token = params.get('share');
    if (!token || taken.current === token || masked) return;
    taken.current = token;
    setParams({}, { replace: true });
    if (token === 'unavailable') { setStatus('Shared input is unavailable. Enable incoming shares in this screen or paste a message.'); return; }
    void takeShare(owner, token).then(result => {
      if (result.image) void scan(result.image);
      else if (result.text) preview(result.text);
      else setStatus('The share expired or is unavailable. Share again or paste the message.');
    }).catch(() => setStatus('The share could not be opened.'));
    // A one-time share token is consumed only once, after the privacy lock opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, params, masked]);

  function preview(value: string, scanResult?: { amount: number | null; occurred_at: string | null; note: string | null; category_id: string | null }) {
    const parsed = parseMessage(value);
    setImage(undefined);
    setKeepImage(false);
    setMessage('');
    setStatus('');
    setDraft(undefined);
    setRememberMerchant(false);
    setRememberAccount(false);
    if ('error' in parsed && (!scanResult || parsed.kind !== 'unrecognized')) {
      setStatus(parsed.error ?? 'Could not read this payment.');
      return;
    }
    const result = 'amount' in parsed ? parsed : undefined;
    const merchant = (result?.merchant || scanResult?.note || '').slice(0, 160);
    const suggestion = merchantRules[normalizeMerchant(merchant)];
    const tail = result?.account ?? '';
    const account = accounts.some(row => row.id === bankAccounts[tail]) ? bankAccounts[tail] : '';
    const category = [suggestion, scanResult?.category_id].find(item => categories.some(row => row.id === item))
      ?? categories.find(row => row.is_default_uncategorized)?.id ?? '';
    const amount = result ? result.amount === null ? '' : (result.amount / 100).toFixed(2) : scanResult?.amount ? scanResult.amount.toFixed(2) : '';
    const scannedDay = scanResult?.occurred_at?.slice(0, 10) ?? '';
    setAccountTail(tail);
    setWarning(result?.warning || (!result ? 'Receipt fields are suggestions. Check the amount, account, category and date.' : ''));
    id.current = crypto.randomUUID();
    setAccepted(false);
    setDraft({ ...blank, amount, type: result?.type ?? 'expense', merchant, category, account, day: result?.day || (validDay(scannedDay) ? scannedDay : ''),
      time: result?.time || '12:00', ref: result?.ref ?? '', method: result?.method ?? '' });
  }

  const originalExpenses = useQuery({
    queryKey: ['transactions', 'refund-originals', owner, draft?.account],
    enabled: draft?.type === 'refund' && !!draft.account,
    queryFn: async () => (await powerSync.getAll<Posting>("SELECT * FROM transactions WHERE user_id=? AND account_id=? AND type='expense' AND debt_id IS NULL ORDER BY occurred_at DESC", [owner, draft?.account])).filter(isRefundablePosting),
  });
  const amount = draft ? parseMinorUnits(draft.amount) : null;
  const ready = !!(draft && amount && draft.type && draft.account && validDay(draft.day) && draft.time && (draft.type !== 'refund' || draft.refundId));
  const duplicate = useQuery({
    queryKey: ['transactions', 'import-check', owner, id.current, draft], enabled: ready,
    queryFn: async () => duplicateFor(powerSync, await posting()),
  });
  function posting() {
    if (!draft || !amount || !draft.type) throw new Error('Complete the payment details.');
    return buildPayment(owner, { ...draft, id: id.current, amount, type: draft.type });
  }
  async function save() {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const row = await posting();
      const receipt = keepImage && image ? await prepareReceipt(image) : null;
      await confirmImports([row], new Set(accepted ? [row.id] : []), undefined,
        receipt ? tx => insertReceipt(tx, owner, row.id, crypto.randomUUID(), receipt) : undefined);
      const merchantKey = normalizeMerchant(draft!.merchant);
      if (rememberMerchant && merchantKey && draft!.category && draft!.type !== 'refund') update({ merchantRules: { ...merchantRules, [merchantKey]: draft!.category } });
      if (rememberAccount && accountTail) update({ bankAccounts: { ...bankAccounts, [accountTail]: draft!.account } });
      setDraft(undefined);
      setImage(undefined);
      setKeepImage(false);
      setRememberMerchant(false);
      setRememberAccount(false);
      setStatus('Payment saved locally.');
      await refreshLedger(client);
    } catch (err) { setStatus(err instanceof Error ? err.message : 'The payment could not be saved.'); }
    finally { setBusy(false); saving.current = false; }
  }

  const change = (key: keyof Draft, value: string) => {
    if (draft) setDraft({ ...draft, [key]: value, ...(key === 'account' ? { refundId: '' } : {}) });
    setAccepted(false);
  };
  const field = (key: keyof Draft, title: string, type = 'text') => <label>{title}<input className="phase-field" type={type}
    value={draft?.[key] ?? ''} maxLength={key === 'note' ? 512 : key === 'merchant' ? 160 : 50} onChange={e => change(key, e.target.value)} /></label>;
  const merchantCategory = draft && categories.find(row => row.id === merchantRules[normalizeMerchant(draft.merchant)]);
  const categoryInput = (value: string, onChange: (value: string) => void) => <select className="phase-field" value={value} onChange={e => onChange(e.target.value)}>
    <option value="">Choose category</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select>;
  const accountInput = (value: string, onChange: (value: string) => void) => <select className="phase-field" value={value} onChange={e => onChange(e.target.value)}>
    <option value="">Choose account</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select>;

  return <div className="phase-page">
    <header className="phase-between"><h1>Payment import</h1><Link to="/accounts" className="phase-link">Accounts</Link></header>
    {statementImportEnabled && <Link to="/statements" className="phase-card"><h2>Statement import</h2><p className="phase-muted">Import a bank statement or review unresolved statement entries.</p></Link>}
    {masked ? <p className="phase-card">Show amounts to review and import payments.</p> : <>
      <section className="phase-card">
        <label>Bank or UPI message<textarea className="phase-field mt-2" value={message} maxLength={12000} rows={4} onChange={e => setMessage(e.target.value)} /></label>
        <div className="phase-actions">
          <button disabled={busy || !message.trim()} className="phase-chip" onClick={() => preview(message)}>Preview message</button>
          <button disabled={busy} className="phase-chip" onClick={() => { id.current = crypto.randomUUID(); setDraft({ ...blank, day: localDate() }); setAccountTail(''); setAccepted(false); setRememberMerchant(false); setRememberAccount(false); setStatus(''); setWarning(''); setMessage(''); }}>Enter manually</button>
          <label className="block">Scan screenshot<input className="phase-field" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (file) void scan(file);
          }} /></label>
        </div>
        {'serviceWorker' in navigator && <button className="phase-chip mt-2" aria-pressed={sharing} onClick={() => void (async () => {
          try {
            if (!navigator.serviceWorker.controller && !sharing) { setStatus('Open the installed production app once, then enable incoming shares.'); return; }
            await setSharedInbox(owner, !sharing); setSharing(!sharing);
          } catch { setStatus('Sharing is unavailable on this browser.'); }
        })()}>{sharing ? 'Disable incoming shares' : 'Enable incoming shares'}</button>}
      </section>
      {draft && <section className="phase-card">
        <h2>Review payment</h2>
        {currency !== '₹' && currency !== 'INR' && <p className="phase-muted">Parsed messages use INR. Verify that the selected account tracks the amount in rupees before confirming.</p>}
        {warning && <p className="phase-muted">{warning}</p>}
        {accountTail && <p className="phase-muted">Account ending {accountTail}. Verify the match below.</p>}
        <div className="phase-form-grid mt-2">
          {field('amount', 'Amount')}
          <label>Type<select className="phase-field" value={draft.type} onChange={e => change('type', e.target.value)}>
            <option value="">Choose type</option><option value="expense">Debit</option><option value="income">Credit</option><option value="refund">Refund</option>
          </select></label>
          {field('merchant', 'Merchant or payee')}{field('ref', 'Payment reference')}
          {field('day', 'Date', 'date')}{field('time', 'Time (Kolkata)', 'time')}
          <label>Account{accountInput(draft.account, value => change('account', value))}</label>
          {draft.type === 'refund' ? <label>Original expense<select className="phase-field" value={draft.refundId} onChange={e => change('refundId', e.target.value)}>
            <option value="">Choose expense</option>{originalExpenses.data?.map(row => <option key={row.id} value={row.id}>
              {localDate(new Date(row.occurred_at))} · {readNote(row.note).text || 'Expense'} · {(row.amount_cents / 100).toFixed(2)}
            </option>)}
          </select></label> : <label>Category{categoryInput(draft.category, value => change('category', value))}</label>}
          {field('method', 'Payment method')}{field('note', 'Note')}
        </div>
        {merchantCategory && draft.type !== 'refund' && <p className="phase-muted mt-2">High confidence · Your confirmed merchant rule suggests {merchantCategory.name}.
          {draft.category !== merchantCategory.id && <button type="button" className="phase-link ml-1" onClick={() => change('category', merchantCategory.id)}>Use suggestion</button>}</p>}
        {accountTail && <label className="block"><input type="checkbox" checked={rememberAccount} onChange={e => setRememberAccount(e.target.checked)} /> Remember this account match</label>}
        {draft.type !== 'refund' && <label className="block"><input type="checkbox" checked={rememberMerchant} onChange={e => setRememberMerchant(e.target.checked)} /> Remember this merchant category</label>}
        {image && <label className="block"><input type="checkbox" checked={keepImage} onChange={e => setKeepImage(e.target.checked)} /> Keep screenshot as a receipt on this device</label>}
        {duplicate.data === 'reference' ? <p role="alert">This payment reference is already in the ledger or Trash.</p> : duplicate.data && <label className="block">
          <input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} /> {label(duplicate.data)} match found. Confirm this is a separate payment.
        </label>}
        {duplicate.isError && ready && <p role="alert">Check the payment reference and other fields before saving.</p>}
        <button className="phase-save" disabled={busy || !ready || (duplicate.isPending || duplicate.isError) || duplicate.data === 'reference' || (!!duplicate.data && !accepted)} onClick={() => void save()}>Confirm payment</button>
      </section>}
      <section className="phase-card">
        <h2>Merchant aliases</h2>
        {Object.entries(merchantRules).map(([name, category]) => <div className="phase-between phase-list-line" key={name}>
          <span>{name}</span>{categoryInput(category, value => { if (value) update({ merchantRules: { ...merchantRules, [name]: value } }); })}
          <button className="phase-chip" aria-label={'Remove alias ' + name} onClick={() => update({ merchantRules: Object.fromEntries(Object.entries(merchantRules).filter(([key]) => key !== name)) })}>Remove</button>
        </div>)}
        <form className="phase-form-grid mt-2" onSubmit={e => {
          e.preventDefault(); const key = normalizeMerchant(alias); if (key && mappedCategory) { update({ merchantRules: { ...merchantRules, [key]: mappedCategory } }); setAlias(''); }
        }}>
          <label>Merchant alias<input className="phase-field" maxLength={160} value={alias} onChange={e => setAlias(e.target.value)} /></label>
          <label>Alias category{categoryInput(mappedCategory, setMappedCategory)}</label>
          <button className="phase-chip" disabled={!normalizeMerchant(alias) || !mappedCategory}>Save alias</button>
        </form>
      </section>
      <section className="phase-card">
        <h2>Remembered bank accounts</h2>
        {Object.entries(bankAccounts).map(([tail, account]) => <div className="phase-between phase-list-line" key={tail}>
          <span>Ending {tail}</span>{accountInput(account, value => { if (value) update({ bankAccounts: { ...bankAccounts, [tail]: value } }); })}
          <button className="phase-chip" aria-label={'Remove account match ' + tail} onClick={() => update({ bankAccounts: Object.fromEntries(Object.entries(bankAccounts).filter(([key]) => key !== tail)) })}>Remove</button>
        </div>)}
        <form className="phase-form-grid mt-2" onSubmit={e => {
          e.preventDefault(); if (/^\d{3,4}$/.test(mappedTail) && mappedAccount) { update({ bankAccounts: { ...bankAccounts, [mappedTail]: mappedAccount } }); setMappedTail(''); }
        }}>
          <label>Last 3–4 digits<input className="phase-field" inputMode="numeric" maxLength={4} value={mappedTail} onChange={e => setMappedTail(e.target.value)} /></label>
          <label>Matched account{accountInput(mappedAccount, setMappedAccount)}</label>
          <button className="phase-chip" disabled={!/^\d{3,4}$/.test(mappedTail) || !mappedAccount}>Save match</button>
        </form>
      </section>
    </>}
    {status && <p className="phase-card" role="status">{status}</p>}
  </div>;
}
