import { useState } from 'react';
import { backendConfigured, supabase } from '../lib/supabase/client';
import { isMultiuser } from '../lib/owner';
import { ChartPie, CloudCheck, LockKeyhole } from 'lucide-react';
import logoImg from '../assets/logo.jpg';

export default function Auth() {
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState(false);

  const handleLogin = async () => {
    setLoading(true);
    setFailure(false);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        ...(isMultiuser ? { queryParams: { prompt: 'select_account' } } : {}),
      },
    });
    if (error) { setFailure(true); setLoading(false); }
  };

  return (
    <main className="signin">
      <header className="signin-brand">
        <img src={logoImg} alt="" />
        <span>Expense Tracker</span>
      </header>
      <div className="signin-layout">
        <section className="signin-copy" aria-labelledby="signin-title">
          <p className="signin-label">Personal expense tracker</p>
          <h1 id="signin-title">Your spending,<br /><em>at a glance.</em></h1>
          <p className="signin-intro">{isMultiuser ? 'Continue with Google to create or open your private expense workspace.' : 'Sign in to track expenses, manage budgets, and see where your money goes.'}</p>
          <button onClick={handleLogin} disabled={loading || !backendConfigured} className="signin-button">
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5 shrink-0">
            <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
            <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
            <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
          </svg>
            {loading ? 'Connecting…' : 'Continue with Google'}
          </button>
          {!backendConfigured && <p className="signin-note">Configure your independent workspace, or start demo mode to preview the app.</p>}
          {failure && <p className="signin-note" role="alert">Could not connect to sign-in. Try again.</p>}
          <p className="signin-note"><LockKeyhole size={14} />Your data syncs privately to your account.</p>
          {isMultiuser && <p className="signin-note"><a className="underline" href="./privacy.html">Privacy policy</a> · <a className="underline" href="./privacy.html#terms">Terms of use</a></p>}
        </section>
        <div className="wallet-scene" aria-hidden="true">
          <div className="wallet-stage">
            <div className="wallet-back" />
            <div className="wallet-card"><i /></div>
            <div className="wallet-receipt">
              <span className="receipt-name">Expense Tracker</span>
              <span className="receipt-type">Expense receipt</span>
              <div className="receipt-rule" />
              <div className="receipt-bars"><i /><i /><i /></div>
              <span className="receipt-code" />
            </div>
            <div className="wallet-front"><span className="wallet-monogram">et.</span></div>
            <div className="wallet-strap"><i>₹</i></div>
          </div>
        </div>
      </div>
      <footer className="signin-footer">
        <span><ChartPie size={17} /> Budgets</span>
        <span><CloudCheck size={18} /> Offline sync</span>
        <span><LockKeyhole size={16} /> Private account</span>
      </footer>
    </main>
  );
}
