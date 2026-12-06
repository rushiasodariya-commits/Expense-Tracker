import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChartNoAxesCombined } from 'lucide-react';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import FinancialReports from '../components/FinancialReports';
import '../components/ledger-workspaces.css';

const AnalyticsDetail = lazy(() => import('./AnalyticsDetail'));

export default function Analytics() {
  const [showReports, setShowReports] = useState(true);
  const { masked } = useOwnerPreferences();
  return <div className="phase-page reports-page">
    <header className="phase-between ledger-workspace-header"><h1><span className="ledger-heading-icon"><ChartNoAxesCombined size={21} aria-hidden="true" /></span> Insights</h1><Link className="phase-chip ledger-header-link" to="/history">History <ArrowUpRight size={15} aria-hidden="true" /></Link></header>
    <nav aria-label="Insights views" className="ledger-view-switch">
      <button className="phase-chip" aria-pressed={showReports} onClick={() => setShowReports(true)}>Reports</button>
      <button className="phase-chip" aria-pressed={!showReports} onClick={() => setShowReports(false)}>Detailed charts and transactions</button>
    </nav>
    {masked ? <section className="phase-card"><h2>Amounts hidden</h2><p className="phase-muted">Show amounts in display settings to open reports and downloads.</p><Link className="phase-link" to="/accounts?panel=preferences">Display settings</Link></section>
      : showReports ? <FinancialReports />
      : <Suspense fallback={<p role="status">Loading detailed charts…</p>}><AnalyticsDetail /></Suspense>}
  </div>;
}
