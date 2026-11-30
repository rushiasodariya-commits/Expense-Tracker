import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import LoansSection from '../components/core/LoansSection';
import FriendPayments from '../components/FriendPayments';
import FriendWorkspace from '../components/FriendWorkspace';
import { formatCurrency } from '../lib/utils';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { useFriends } from '../lib/hooks/useLedger';

export default function Friends() {
  const [params] = useSearchParams();
  const receivable = params.get('side') !== 'payable';
  const { data, isPending, isError } = useFriends();
  const currency = useUIStore(state => state.currency);
  useOwnerPreferences();
  const people = data?.filter(person => receivable ? person.outstanding > 0 : person.outstanding < 0);
  return <div className="phase-page">
    <header className="phase-header"><Link to="/" className="phase-icon-button" aria-label="Back to Home"><ArrowLeft size={21} /></Link>
      <h1>{receivable ? 'Friends owe you' : 'You owe friends'}</h1></header>
    <div className="phase-actions">
      <Link className="phase-chip" to="/friends?side=receivable">Receivables</Link>
      <Link className="phase-chip" to="/friends?side=payable">Payables</Link>
    </div>
    <section className="phase-card">
      {isPending ? <p role="status">Loading friend balances…</p> : isError ? <p role="alert">Could not load friend balances.</p>
        : !people?.length ? <p className="phase-muted">No outstanding balances.</p>
        : people.map(person => <div className="phase-between phase-list-line" key={person.id}><span>{person.person}</span>
          <span className={receivable ? 'phase-money phase-positive' : 'phase-money phase-negative'}>{formatCurrency(Math.abs(person.outstanding), currency, true)}</span></div>)}
    </section>
    {receivable ? <div className="mt-3"><LoansSection /></div> : <FriendPayments />}
    <FriendWorkspace />
  </div>;
}
