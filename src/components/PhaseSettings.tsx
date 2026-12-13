import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown } from 'lucide-react';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { homeWidgets, preferenceDefaults, useOwnerPreferences, useOwnerStore, type Favorite, type OwnerPreferences } from '../lib/ownerPreferences';
import { makePin, pinHash } from '../lib/privateFiles';
import { parseMinorUnits } from '../lib/ledger';
import { useUIStore } from '../stores/useUIStore';

const emptyFavorite = { id: '', label: '', amount: '', categoryId: '', accountId: '', method: '', note: '' };

function reorder<T>(values: T[], index: number, offset: number) {
  const next = [...values];
  const target = index + offset;
  if (index < 0 || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export default function PhaseSettings() {
  const prefs = useOwnerPreferences();
  const update = useOwnerStore(state => state.update);
  const { data: accounts = [] } = useAccounts();
  const { data: categories = [] } = useCategories();
  const { defaultAccountId, setDefaultAccountId } = useUIStore();
  const { order, hidden } = homeWidgets(prefs);
  const [colorCategory, setColorCategory] = useState('');
  const [favorite, setFavorite] = useState<Favorite>(emptyFavorite);
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  async function togglePin() {
    setError('');
    if (!/^\d{6,12}$/.test(pin) || (!prefs.lock && pin !== confirmation)) {
      setError(prefs.lock ? 'Enter your current PIN.' : 'Enter and confirm the same 6–12 digit PIN.');
      return;
    }
    setWorking(true);
    try {
      if (!prefs.lock) update({ lock: await makePin(pin) });
      else if (prefs.lock.hash === await pinHash(pin, prefs.lock.salt)) update({ lock: undefined });
      else setError('Incorrect PIN.');
      setPin('');
      setConfirmation('');
    } catch { setError('The app lock requires a secure browser context.'); }
    finally { setWorking(false); }
  }

  function saveFavorite() {
    if (!favorite.label.trim() || !favorite.categoryId || (favorite.amount && parseMinorUnits(favorite.amount) === null)) return;
    const row = { ...favorite, id: favorite.id || crypto.randomUUID(), label: favorite.label.trim() };
    update({ favorites: favorite.id ? prefs.favorites.map(item => item.id === favorite.id ? row : item) : [...prefs.favorites, row] });
    setFavorite(emptyFavorite);
    setEditing(false);
  }

  return <>
    <section className="phase-card">
      <h2 className="font-semibold">Display and privacy</h2>
      <div className="phase-form-grid mt-3">
        <label>Theme<select className="phase-field" value={prefs.theme} onChange={event => update({ theme: event.target.value as OwnerPreferences['theme'] })}>
          <option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select></label>
        <label>Keep Trash<select className="phase-field" value={prefs.retentionDays} onChange={event => update({ retentionDays: Number(event.target.value) })}>
          {[7, 30, 90, 365].map(days => <option key={days} value={days}>{days} days</option>)}</select></label>
        <label className="phase-full-width">Default payment account<select className="phase-field" value={defaultAccountId ?? ''}
          onChange={event => setDefaultAccountId(event.target.value || null)}>
          <option value="">Use last account</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select></label>
      </div>
      {'vibrate' in navigator && <label className="tracking-switch-row">
        <span className="phase-grow">Keypad haptics</span>
        <input type="checkbox" role="switch" className="tracking-switch" checked={prefs.haptics}
          onChange={event => update({ haptics: event.target.checked })} />
      </label>}
      <details className="phase-list-line settings-disclosure">
        <summary>App lock PIN <ChevronDown size={17} aria-hidden="true" /></summary>
        <form onSubmit={event => { event.preventDefault(); void togglePin(); }}>
        <p className="phase-muted">The PIN locks the app when opened on this browser. On-device data remains readable to someone with access to browser storage.</p>
        <label className="block mt-2">{prefs.lock ? 'Current PIN' : 'New PIN'}<input className="phase-field mt-1" type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={pin} onChange={event => setPin(event.target.value)} /></label>
        {!prefs.lock && <label className="block mt-2">Confirm PIN<input className="phase-field mt-1" type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>}
        <button className="phase-chip mt-2" disabled={working || !pin}>{prefs.lock ? 'Remove app lock' : 'Enable app lock'}</button>
        {error && <p role="alert" className="phase-negative">{error}</p>}
        </form>
      </details>
    </section>
    <details className="phase-card settings-disclosure">
      <summary>Quick categories and favorites <ChevronDown size={17} aria-hidden="true" /></summary>
      <p className="phase-muted">Pin categories in the order you want them shown on Home.</p>
      <div className="phase-actions">{categories.map(category => {
        const active = prefs.pinnedCategories.includes(category.id);
        return <button key={category.id} type="button" className="phase-chip" aria-pressed={active}
          onClick={() => update({ pinnedCategories: active ? prefs.pinnedCategories.filter(id => id !== category.id) : [...prefs.pinnedCategories, category.id] })}>{category.name}</button>;
      })}</div>
      {prefs.pinnedCategories.filter(id => categories.some(category => category.id === id)).map(id => {
        const label = categories.find(category => category.id === id)?.name;
        return <div className="phase-between phase-list-line" key={id}><span>{label}</span>
          <button className="phase-chip" onClick={() => update({ pinnedCategories: reorder(prefs.pinnedCategories, prefs.pinnedCategories.indexOf(id), -1) })} aria-label={`Move ${label} earlier`}>↑</button></div>;
      })}
      <div className="phase-list-line">
        {prefs.favorites.map((item, index) => <div className="phase-between phase-list-line flex-wrap" key={item.id}>
          <span className="phase-grow">{item.label}</span>
          <button className="phase-chip" aria-label={`Move ${item.label} earlier`} disabled={index === 0} onClick={() => update({ favorites: reorder(prefs.favorites, index, -1) })}>↑</button>
          <button className="phase-chip" onClick={() => { setFavorite(item); setEditing(true); }}>Edit</button>
          <button className="phase-chip" onClick={() => update({ favorites: prefs.favorites.filter(row => row.id !== item.id) })}>Unpin</button>
        </div>)}
        <button className="phase-chip mt-2" onClick={() => { setFavorite(emptyFavorite); setEditing(true); }}>Add favorite</button>
      </div>
      {editing && <form className="phase-form-grid mt-3" onSubmit={event => { event.preventDefault(); saveFavorite(); }}>
        <label>Label<input className="phase-field" required maxLength={40} value={favorite.label} onChange={event => setFavorite({ ...favorite, label: event.target.value })} /></label>
        <label>Amount (optional)<input className="phase-field" inputMode="decimal" maxLength={13} value={favorite.amount} onChange={event => setFavorite({ ...favorite, amount: event.target.value })} /></label>
        <label>Category<select className="phase-field" required value={favorite.categoryId} onChange={event => setFavorite({ ...favorite, categoryId: event.target.value })}>
          <option value="">Choose category</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Account<select className="phase-field" value={favorite.accountId} onChange={event => setFavorite({ ...favorite, accountId: event.target.value })}>
          <option value="">Use default</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Payment method<input className="phase-field" maxLength={40} value={favorite.method} onChange={event => setFavorite({ ...favorite, method: event.target.value })} /></label>
        <label>Note<input className="phase-field" maxLength={512} value={favorite.note} onChange={event => setFavorite({ ...favorite, note: event.target.value })} /></label>
        <button type="button" className="phase-chip" onClick={() => setEditing(false)}>Cancel</button>
        <button className="phase-chip" disabled={Boolean(favorite.amount && parseMinorUnits(favorite.amount) === null)}>Save favorite</button>
      </form>}
    </details>
    <details className="phase-card settings-disclosure">
      <summary>Category colors <ChevronDown size={17} aria-hidden="true" /></summary>
      <div className="phase-form-grid mt-2">
        <label>Category to color<select className="phase-field" value={colorCategory} onChange={event => setColorCategory(event.target.value)}>
          <option value="">Choose category</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label>Category color<input className="phase-field category-color" type="color" disabled={!colorCategory} value={prefs.categoryColors?.[colorCategory] ?? '#51e6a1'}
          onChange={event => update({ categoryColors: { ...prefs.categoryColors, [colorCategory]: event.target.value } })} /></label>
      </div>
      {!!prefs.categoryColors?.[colorCategory] && <button className="phase-chip mt-2" onClick={() => update({ categoryColors: Object.fromEntries(Object.entries(prefs.categoryColors ?? {}).filter(([id]) => id !== colorCategory)) })}>Restore default color</button>}
    </details>
    <details className="phase-card settings-disclosure">
      <summary>Home widgets <ChevronDown size={17} aria-hidden="true" /></summary>
      {order.map((widget, index) => <div className="phase-between phase-list-line flex-wrap" key={widget}>
        <span className="phase-grow">{widget}</span>
        <button className="phase-chip" aria-label={`Move ${widget} earlier`} disabled={!index} onClick={() => update({ widgets: reorder(order, index, -1), hiddenWidgets: hidden })}><ArrowUp size={16} aria-hidden="true" /></button>
        <button className="phase-chip" aria-label={`Move ${widget} later`} disabled={index === order.length - 1} onClick={() => update({ widgets: reorder(order, index, 1), hiddenWidgets: hidden })}><ArrowDown size={16} aria-hidden="true" /></button>
        <button className="phase-chip" aria-label={`${hidden.includes(widget) ? 'Show' : 'Hide'} ${widget}`} onClick={() => update({ widgets: order, hiddenWidgets: hidden.includes(widget) ? hidden.filter(name => name !== widget) : [...hidden, widget] })}>
          {hidden.includes(widget) ? 'Show' : 'Hide'}
        </button>
      </div>)}
      <button className="phase-chip mt-3" onClick={() => update({ widgets: preferenceDefaults.widgets, hiddenWidgets: preferenceDefaults.hiddenWidgets })}>Reset widgets</button>
    </details>
  </>;
}
