import { Link, NavLink } from 'react-router-dom';
import { House, List, Plus, ChartNoAxesColumn, PanelsTopLeft, WalletCards } from 'lucide-react';
import { useUIStore } from '../stores/useUIStore';

export default function Navigation() {
  const openQuickEntry = useUIStore(state => state.openQuickEntry);
  const links = [['/', House, 'Home'], ['/history', List, 'History'],
    ['/analytics', ChartNoAxesColumn, 'Insights'], ['/accounts', PanelsTopLeft, 'Manage']] as const;
  return (
    <nav aria-label="Main navigation" className="phase-nav">
      <Link to="/" className="workspace-brand"><WalletCards size={20} aria-hidden="true" /> Expense Tracker</Link>
      {links.map(([to, Icon, label], index) => (
        <span className="contents" key={to}>
          {index === 2 && <button type="button" className="phase-add" aria-label="Add expense" onClick={() => openQuickEntry()}>
            <Plus size={24} strokeWidth={2} aria-hidden="true" /><span>Add expense</span></button>}
          <NavLink to={to} end={to === '/'} className="phase-nav-link"
            aria-label={to === '/accounts' ? 'Manage accounts and settings' : undefined}>
            <Icon size={21} strokeWidth={1.8} aria-hidden="true" />{label}
          </NavLink>
        </span>
      ))}
    </nav>
  );
}
