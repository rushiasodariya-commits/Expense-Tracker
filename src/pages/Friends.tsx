import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, UsersRound } from 'lucide-react';
import LoansSection from '../components/core/LoansSection';
import FriendPayments from '../components/FriendPayments';
import FriendWorkspace from '../components/FriendWorkspace';
import { formatCurrency } from '../lib/utils';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { useFriends } from '../lib/hooks/useLedger';
import '../components/ledger-workspaces.css';

export default function Friends() {
  const [params] = useSearchParams();
  const receivable = params.get('side') !== 'payable';
  const { data, isPending, isError } = useFriends();
  const currency = useUIStore(state => state.currency);
  const { masked } = useOwnerPreferences();
  const people = data?.filter(person => receivable ? person.outstanding > 0 : person.outstanding < 0);
  const Direction = receivable ? ArrowDownLeft : ArrowUpRight;
  return <div className="phase-page friends-page">
    <header className="phase-header ledger-workspace-header"><Link to="/" className="phase-icon-button" aria-label="Back to Home"><ArrowLeft size={21} aria-hidden="true" /></Link>
      <h1>{receivable ? 'Friends owe you' : 'You owe friends'}</h1></header>
    <nav className="ledger-view-switch" aria-label="Friend balance views">
      <Link className="phase-chip" to="/friends?side=receivable" aria-current={receivable ? 'page' : undefined}>Receivables</Link>
      <Link className="phase-chip" to="/friends?side=payable" aria-current={receivable ? undefined : 'page'}>Payables</Link>
    </nav>
    <section className="phase-card friend-overview">
      <div className="friend-card-heading"><span className="ledger-heading-icon"><Direction size={18} aria-hidden="true" /></span><h2>Outstanding balances</h2></div>
      {isPending ? <p role="status">Loading friend balances…</p> : isError ? <p role="alert">Could not load friend balances.</p>
        : !people?.length ? <p className="phase-muted">No outstanding balances.</p>
        : <ul className="friend-balance-list">{people.map(person => <li className="friend-balance-row" key={person.id}>
          <span className="friend-person-icon" aria-hidden="true"><UsersRound size={16} /></span><span className="phase-grow">{person.person}</span>
          <span className={receivable ? 'phase-money phase-positive' : 'phase-money phase-negative'}>{masked ? '••••' : formatCurrency(Math.abs(person.outstanding), currency, true)}</span>
        </li>)}</ul>}
    </section>
    <div className="friend-payment-area">{receivable ? <LoansSection /> : <FriendPayments />}</div>
    <FriendWorkspace />
  </div>;
}
