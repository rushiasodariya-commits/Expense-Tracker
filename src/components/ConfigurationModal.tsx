import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Globe, Palette, DatabaseBackup, Save } from 'lucide-react';
import { useUIStore } from '../stores/useUIStore';
import { powerSync } from '../lib/powersync/db';
import { getExpenseOwner } from '../lib/supabase/client';

const CURRENCIES = [
  { symbol: '$', label: 'USD' },
  { symbol: '€', label: 'EUR' },
  { symbol: '£', label: 'GBP' },
  { symbol: '₹', label: 'INR' },
];

const ACCENTS = [
  { name: 'Default mint', color: '' },
  { name: 'Lavender', color: '#c4b5fd' },
  { name: 'Rose',     color: '#fda4af' },
  { name: 'Mint',     color: '#6ee7b7' },
  { name: 'Sky',      color: '#bae6fd' },
];

export default function ConfigurationModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { currency, setCurrency, accentColor, setAccentColor } = useUIStore();
  const [tempCurrency, setTempCurrency] = useState(currency);
  const [tempColor, setTempColor] = useState(accentColor);
  const [isSaving, setIsSaving] = useState(false);

  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState('');

  async function checkLocalDatabase() {
    setChecking(true);
    setCheckResult('');
    try {
      const result = await powerSync.getOptional<{ quick_check: string }>('PRAGMA quick_check(1)');
      setCheckResult(result?.quick_check === 'ok' ? 'Local database integrity check passed.' : 'The local database reported an integrity problem.');
    } catch {
      setCheckResult('The local database check could not run on this device.');
    } finally {
      setChecking(false);
    }
  }

  const handleSave = async () => {
    setError('');
    setIsSaving(true);
    try {
      const owner = await getExpenseOwner();
      if (owner) {
        const isoCode = CURRENCIES.find(c => c.symbol === tempCurrency)?.label || 'USD';
        const existing = await powerSync.getAll('SELECT id FROM user_settings WHERE user_id = ? LIMIT 1', [owner]);
        
        if (existing.length > 0) {
          const row = existing[0] as any;
          await powerSync.execute(
            'UPDATE user_settings SET base_currency = ? WHERE id = ?',
            [isoCode, row.id]
          );
        } else {
          await powerSync.execute(
            `INSERT INTO user_settings (id, user_id, base_currency, has_seen_tutorial, created_at) 
             VALUES (?, ?, ?, 0, ?)`,
            [owner, owner, isoCode, new Date().toISOString()]
          );
        }
      }
      setCurrency(tempCurrency);
      setAccentColor(tempColor);
      onOpenChange(false);
    } catch {
      setError('Could not save settings. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenChange = (v: boolean) => {
    if (!v) {
      if (accentColor) document.documentElement.style.setProperty('--custom-accent', accentColor);
      else document.documentElement.style.removeProperty('--custom-accent');
    }
    onOpenChange(v);
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet settings-manager data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Choose display currency and accent.</Dialog.Description>
          <div className="settings-manager-title">
            <Dialog.Title className="text-lg font-bold text-p-text">Configuration</Dialog.Title>
            <Dialog.Close aria-label="Close" className="phase-icon-button">
              <X size={16} aria-hidden="true" className="text-p-text-sub" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="phase-negative">{error}</p>}

          <div className="flex flex-col gap-6">
            {/* Currency */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-p-text">
                <Globe size={16} className="text-p-primary" />
                <h4 className="font-semibold text-sm">Display Currency</h4>
              </div>
              <div className="flex gap-2">
                {CURRENCIES.map(({ symbol, label }) => (
                  <button
                    key={symbol}
                    onClick={() => setTempCurrency(symbol)}
                    aria-pressed={tempCurrency === symbol}
                    className={`flex-1 py-2 rounded-xl border text-sm font-semibold transition-all ${
                      tempCurrency === symbol
                        ? 'border-p-primary-border bg-p-primary-dim text-p-primary'
                        : 'border-p-outline text-p-text-sub hover:text-p-text'
                    }`}
                  >
                    <span className="block text-lg">{symbol}</span>
                    <span className="text-[10px] opacity-70">{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Accent */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-p-text">
                <Palette size={16} className="text-p-primary" />
                <h4 className="font-semibold text-sm">Interface Accent</h4>
              </div>
              <div className="flex flex-wrap gap-2">
                {ACCENTS.map(({ name, color }) => (
                  <button
                    key={name}
                    onClick={() => {
                      setTempColor(color);
                      if (color) document.documentElement.style.setProperty('--custom-accent', color);
                      else document.documentElement.style.removeProperty('--custom-accent');
                    }}
                    aria-label={name}
                    aria-pressed={tempColor === color}
                    className="settings-accent"
                  ><span style={{ backgroundColor: color || '#a7ebc7' }} /></button>
                ))}
              </div>
            </div>

            {/* Validate */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-p-text">
                <DatabaseBackup size={16} className="text-p-primary" />
                <h4 className="font-semibold text-sm">Data Integrity</h4>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => void checkLocalDatabase()}
                  disabled={checking}
                  className="phase-chip flex-1"
                >
                  {checking ? 'Checking local database…' : 'Validate Local Schema'}
                </button>
                <button
                  onClick={() => {
                    useUIStore.getState().setHasSeenTutorial(false);
                    onOpenChange(false);
                  }}
                  className="phase-chip flex-1"
                >
                  Replay Tutorial
                </button>
              </div>
              {checkResult && <p className="phase-muted settings-manager-status" role="status">{checkResult}</p>}
            </div>

            <div className="pt-2">
              <button
                onClick={handleSave}
                disabled={isSaving}
                className="w-full p-btn-primary flex items-center justify-center gap-2"
              >
                {isSaving ? 'Saving…' : <><Save size={16} /> Save Changes</>}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
