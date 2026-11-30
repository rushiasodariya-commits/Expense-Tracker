import { NavLink } from 'react-router-dom';
import { House, List, Plus, ChartPie, CreditCard } from 'lucide-react';
import { useUIStore } from '../stores/useUIStore';

export default function Navigation() {
  const openQuickEntry = useUIStore(state => state.openQuickEntry);
  const links = [['/', House, 'Home'], ['/history', List, 'History'],
    ['/analytics', ChartPie, 'Insights'], ['/accounts', CreditCard, 'Accounts']] as const;
  return (
    <nav aria-label="Main navigation" className="phase-nav">
      {links.map(([to, Icon, label], index) => (
        <span className="contents" key={to}>
          {index === 2 && <button type="button" className="phase-add" aria-label="Add expense" onClick={() => openQuickEntry()}><Plus size={27} strokeWidth={2.2} /></button>}
          <NavLink to={to} end={to === '/'} className="phase-nav-link">
            <Icon size={21} strokeWidth={1.8} aria-hidden="true" />{label}
          </NavLink>
        </span>
      ))}
    </nav>
  );
}
