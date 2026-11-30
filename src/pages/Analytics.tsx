import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChartNoAxesCombined } from 'lucide-react';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import FinancialReports from '../components/FinancialReports';

const AnalyticsDetail = lazy(() => import('./AnalyticsDetail'));

export default function Analytics() {
  const [showReports, setShowReports] = useState(true);
  const { masked } = useOwnerPreferences();
  return <div className="phase-page reports-page">
    <header className="phase-between"><h1><ChartNoAxesCombined size={22} aria-hidden="true" /> Insights</h1><Link className="phase-link" to="/history">History</Link></header>
    <nav aria-label="Insights views" className="phase-actions">
      <button className="phase-chip" aria-pressed={showReports} onClick={() => setShowReports(true)}>Reports</button>
      <button className="phase-chip" aria-pressed={!showReports} onClick={() => setShowReports(false)}>Detailed charts and transactions</button>
    </nav>
    {masked ? <section className="phase-card"><h2>Amounts hidden</h2><p className="phase-muted">Show amounts in display settings to open reports and downloads.</p><Link className="phase-link" to="/accounts">Display settings</Link></section>
      : showReports ? <FinancialReports />
      : <Suspense fallback={<p role="status">Loading detailed charts…</p>}><AnalyticsDetail /></Suspense>}
  </div>;
}
