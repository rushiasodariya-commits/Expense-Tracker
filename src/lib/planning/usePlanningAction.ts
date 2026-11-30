import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshLedger } from '../transactions';

export function usePlanningAction() {
  const query = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef(false);
  async function run(task: () => Promise<unknown>, success: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setStatus('');
    try { await task(); await refreshLedger(query); setStatus(success); }
    catch (error) { await query.invalidateQueries({ queryKey: ['receipts'] }); setStatus(error instanceof Error ? error.message : 'Could not save the change.'); }
    finally { setBusy(false); active.current = false; }
  }
  return { busy, status, run, setStatus };
}

export async function shareSummary(text: string) {
  if (navigator.share) {
    try { await navigator.share({ text }); return; }
    catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return; }
  }
  await navigator.clipboard.writeText(text);
}
