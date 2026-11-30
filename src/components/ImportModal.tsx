import { useState, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, UploadCloud, FileSpreadsheet, ArrowRight, CheckCircle2 } from 'lucide-react';
import Papa from 'papaparse';
import { powerSync } from '../lib/powersync/db';
import { getExpenseOwner } from '../lib/supabase/client';
import { refreshLedger, type Posting } from '../lib/transactions';
import { confirmImports, duplicateFor } from '../lib/automationStore';
import { containsVerification, findDuplicate, normalizeMerchant, parseCsvAmount, parseCsvDate, paymentToken } from '../lib/automation';
import { localDate, writeNote } from '../lib/ledger';
import { getOwnerPreferences, useOwnerPreferences } from '../lib/ownerPreferences';
import { cleanTransactionNote, formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import { useQueryClient } from '@tanstack/react-query';
import { v4 as uuidv4 } from 'uuid';
import { guessIconFromName } from '../lib/utils';
import { useAccounts, useCategories } from '../lib/hooks/queries';

const REQUIRED_FIELDS = ['Date', 'Amount'];
const OPTIONAL_FIELDS = ['Category', 'Account', 'Note', 'Type', 'Reference'];
const ALL_FIELDS = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS];

export default function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({}); // Target Field -> CSV Header
  const [isImporting, setIsImporting] = useState(false);
  const [importStats, setImportStats] = useState({ txs: 0, newAccounts: 0, newCategories: 0 });

  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const [plan, setPlan] = useState<{
    rows: { posting: Posting; duplicate: boolean; blocked: boolean; selected: boolean }[];
    accounts: Map<string, { id: string; user_id: string; name: string; starting_balance_cents: number; is_hidden: number; created_at: string }>;
    categories: Map<string, { id: string; user_id: string; name: string; icon: string; is_default_uncategorized: number; created_at: string }>;
    skipped: number;
  }>();
  const [previewPage, setPreviewPage] = useState(0);
  const [failure, setFailure] = useState('');
  const confirming = useRef(false);
  const [dateOrder, setDateOrder] = useState<'mdy' | 'dmy'>('mdy');
  const { data: existingAccounts } = useAccounts(true);
  const { data: existingCategories } = useCategories();
  const queryClient = useQueryClient();

  const fileInputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setStep(1);
    setPlan(undefined);
    setPreviewPage(0);
    setFailure('');
    setFile(null);
    setHeaders([]);
    setMapping({});
    setIsImporting(false);
    setImportStats({ txs: 0, newAccounts: 0, newCategories: 0 });
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) {
      onClose();
      // Delay reset slightly so exit animation plays smoothly
      setTimeout(reset, 300);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;

    setFile(selectedFile);
    
    Papa.parse(selectedFile, {
      header: true,
      skipEmptyLines: true,
      preview: 5,
      complete: (results) => {
        const fileHeaders = results.meta.fields || [];
        setHeaders(fileHeaders);

        // Auto-guess mapping
        const guessedMapping: Record<string, string> = {};
        ALL_FIELDS.forEach(field => {
          const match = fileHeaders.find(h => field === 'Reference' ? /\breference\b|\b(?:utr|rrn)\b/i.test(h)
            : field === 'Date' ? /date|timestamp/i.test(h) : h.toLowerCase().includes(field.toLowerCase()));
          if (match) guessedMapping[field] = match;
        });
        setMapping(guessedMapping);
        setStep(2);
      }
    });
  };

  const canProceedToImport = REQUIRED_FIELDS.every(field => mapping[field]);

  const executeImport = async () => {
    if (!file || !canProceedToImport) return;
    setIsImporting(true);
    setFailure('');

    try {
      const userId = await getExpenseOwner();
      if (!userId) throw new Error('Not authenticated');

      // Parse full file
      const results = await new Promise<Papa.ParseResult<Record<string, string>>>((resolve, reject) => {
        Papa.parse(file, {
          header: true,
          skipEmptyLines: true,
          complete: resolve,
          error: reject,
        });
      });

      const transactionsToInsert: Posting[] = [];
      const newAccountsToInsert: NonNullable<typeof plan>['accounts'] = new Map(); // name -> object
      const newCategoriesToInsert: NonNullable<typeof plan>['categories'] = new Map(); // name -> object

      // Helper to find or queue account
      const getOrCreateAccount = (accountName: string | undefined) => {
        const nameUpper = accountName?.trim().toUpperCase();
        if (!nameUpper) return null;
        const existing = existingAccounts?.find(row => row.name?.trim().toUpperCase() === nameUpper);
        if (existing) return existing.id;
        
        let pending = newAccountsToInsert.get(nameUpper);
        if (!pending) {
          pending = {
            id: uuidv4(),
            user_id: userId,
            name: accountName!.trim(),
            starting_balance_cents: 0,
            is_hidden: 0,
            created_at: new Date().toISOString()
          };
          newAccountsToInsert.set(nameUpper, pending);
        }
        return pending.id;
      };

      // Helper to find or queue category
      const getOrCreateCategory = (categoryName: string | undefined) => {
        const nameUpper = categoryName?.trim().toUpperCase();
        if (!nameUpper) return null;
        const existing = existingCategories?.find(row => row.name?.trim().toUpperCase() === nameUpper);
        if (existing) return existing.id;
        
        let pending = newCategoriesToInsert.get(nameUpper);
        if (!pending) {
          pending = {
            id: uuidv4(),
            user_id: userId,
            name: categoryName!.trim(),
            icon: guessIconFromName(categoryName!.trim()),
            is_default_uncategorized: 0,
            created_at: new Date().toISOString()
          };
          newCategoriesToInsert.set(nameUpper, pending);
        }
        return pending.id;
      };

      const invalidRows = new Set(results.errors.flatMap(error => error.row === undefined ? [] : [error.row]));
      for (const [index, row] of results.data.entries()) {
        if (invalidRows.has(index) || Object.values(row).some(value => containsVerification(String(value)))) continue;
        const rawDate = row[mapping['Date']];
        const rawAmount = row[mapping['Amount']];
        if (!rawDate || !rawAmount) continue;

        const payment = parseCsvAmount(rawAmount, row[mapping.Type] ?? '');
        const dateIso = parseCsvDate(rawDate, dateOrder);
        if (!payment || !dateIso) continue;
        const { cents: amountCents, type } = payment;

        let accountId = mapping['Account'] ? getOrCreateAccount(row[mapping['Account']]) : null;
        
        // If no account mapped/found, use a generic one
        if (!accountId) accountId = getOrCreateAccount('Imported Data');


        const note = mapping['Note'] ? String(row[mapping['Note']] ?? '').trim() : '';
        if (containsVerification(note)) continue;
        let reference: string;
        try { reference = await paymentToken(userId, type, String(row[mapping.Reference] ?? '')); }
        catch { continue; }
        const rule = getOwnerPreferences().merchantRules?.[normalizeMerchant(note)];
        const categoryId = (mapping['Category'] ? getOrCreateCategory(row[mapping['Category']]) : null) ?? existingCategories?.find(row => row.id === rule)?.id ?? null;

        transactionsToInsert.push({
          id: reference || uuidv4(),
          user_id: userId,
          amount_cents: amountCents,
          type,
          occurred_at: dateIso,
          account_id: accountId,
          category_id: categoryId,
          debt_id: null,
          note: writeNote(note, reference ? { 'payment-ref': [reference] } : {}),
          created_at: new Date().toISOString()
        });
      }

      const rows = await powerSync.readTransaction(async tx => {
        const result: NonNullable<typeof plan>['rows'] = [];
        const seen: Posting[] = [];
        for (const posting of transactionsToInsert) {
          const match = (await duplicateFor(tx, posting)) || findDuplicate(posting, seen);
          result.push({ posting, duplicate: !!match, blocked: match === 'reference', selected: !match });
          seen.push(posting);
        }
        return result;
      });
      setPlan({ rows, accounts: newAccountsToInsert, categories: newCategoriesToInsert, skipped: results.data.length - rows.length });
      setPreviewPage(0);
      setStep(4);
    } catch { setFailure('Could not preview the CSV. Check the column mapping and values.'); }
    finally { setIsImporting(false); }
  };

  async function savePlan() {
    if (!plan || confirming.current) return;
    const rows = plan.rows.filter(row => row.selected);
    if (!rows.length) return;
    confirming.current = true;
    setIsImporting(true); setFailure('');
    const chosenAccounts = [...plan.accounts.values()].filter(item => rows.some(row => row.posting.account_id === item.id));
    const chosenCategories = [...plan.categories.values()].filter(item => rows.some(row => row.posting.category_id === item.id));
    try {
      await confirmImports(rows.map(row => row.posting), new Set(rows.filter(row => row.duplicate).map(row => row.posting.id)), async tx => {
        for (const [table, proposed] of [['accounts', chosenAccounts], ['categories', chosenCategories]] as const) {
          const existing = await tx.getAll<{ name: string | null }>('SELECT name FROM ' + table + ' WHERE user_id=?', [rows[0].posting.user_id]);
          if (proposed.some(item => existing.some(row => row.name?.trim().toUpperCase() === item.name.toUpperCase()))) {
            throw new Error('Accounts or categories changed after preview. Go back and preview the CSV again.');
          }
        }
        for (const item of chosenAccounts) await tx.execute('INSERT INTO accounts (id,user_id,name,starting_balance_cents,is_hidden,created_at) VALUES (?,?,?,?,?,?)',
          [item.id, item.user_id, item.name, item.starting_balance_cents, item.is_hidden, item.created_at]);
        for (const item of chosenCategories) await tx.execute('INSERT INTO categories (id,user_id,name,icon,is_default_uncategorized,created_at) VALUES (?,?,?,?,?,?)',
          [item.id, item.user_id, item.name, item.icon, item.is_default_uncategorized, item.created_at]);
      });
      void refreshLedger(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      setImportStats({ txs: rows.length, newAccounts: chosenAccounts.length, newCategories: chosenCategories.length });
      setStep(3);
    } catch (error) { setFailure(error instanceof Error ? error.message : 'Import failed. Refresh the preview and try again.'); }
    finally { confirming.current = false; setIsImporting(false); }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet p-6 pb-10 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom duration-300 max-h-[90vh] overflow-y-auto">
          <Dialog.Description className="sr-only">Map a CSV file into the local ledger.</Dialog.Description>
          
          <div className="flex items-center justify-between mb-6">
            <Dialog.Title className="text-lg font-bold text-p-text flex items-center gap-2">
              <FileSpreadsheet size={20} className="text-p-primary" />
              Import CSV
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className="icon-btn-hit w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center hover:bg-white/10 transition-colors">
              <X size={16} aria-hidden="true" className="text-p-text-sub" />
            </Dialog.Close>
          </div>

          {step === 1 && (
            <div className="flex flex-col gap-6">
              <p className="text-sm text-p-text-sub">
                Upload a CSV file containing transactions from your bank, Mint, YNAB, or any other app.
              </p>
              
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex flex-col items-center justify-center gap-3 border-2 border-dashed border-p-outline hover:border-p-primary-border rounded-3xl p-10 transition-colors bg-white/[0.02] hover:bg-white/[0.04]"
              >
                <UploadCloud size={32} className="text-p-primary" />
                <span className="text-sm font-semibold">Select CSV File</span>
                <span className="text-xs text-p-text-sub">.csv files only</span>
              </button>
              <input 
                ref={fileInputRef}
                type="file" 
                accept=".csv" 
                className="hidden" 
                onChange={handleFileUpload}
              />
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col gap-6">
              <p className="text-sm text-p-text-sub">
                Match the columns from your CSV to the fields in the app. <br/>
                <span className="text-p-text text-xs font-semibold mt-1 inline-block">The preview lists new accounts or categories before you confirm.</span>
              </p>

              <div className="flex flex-col gap-3">
                <label>Ambiguous dates such as 03/04
                  <select className="phase-field" value={dateOrder} onChange={e => setDateOrder(e.target.value as 'mdy' | 'dmy')}>
                    <option value="mdy">Month / day</option><option value="dmy">Day / month</option>
                  </select>
                </label>
                {ALL_FIELDS.map(field => {
                  const isRequired = REQUIRED_FIELDS.includes(field);
                  return (
                    <div key={field} className="flex items-center justify-between gap-4 p-3 rounded-2xl border border-p-outline bg-p-bg">
                      <div className="flex flex-col">
                        <span className="text-sm font-semibold flex items-center gap-2">
                          {field} {isRequired && <span className="text-[10px] text-p-rose font-bold bg-p-rose-dim px-1.5 py-0.5 rounded">REQ</span>}
                        </span>
                      </div>
                      <select 
                        className="p-input py-2 text-sm w-48 text-right bg-transparent border-none appearance-none cursor-pointer"
                        value={mapping[field] || ''}
                        onChange={(e) => setMapping({ ...mapping, [field]: e.target.value })}
                        dir="rtl"
                      >
                        <option value="">-- Ignore --</option>
                        {headers.map(h => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>

              <button 
                onClick={executeImport} 
                disabled={isImporting || !canProceedToImport}
                className="p-btn-primary flex items-center justify-center gap-2 mt-2"
              >
                {isImporting ? 'Checking…' : 'Preview CSV'}
                {!isImporting && <ArrowRight size={16} />}
              </button>
            </div>
          )}

          {failure && <p className="phase-negative" role="alert">{failure}</p>}
          {step === 4 && plan && <section>
            <h3 className="font-semibold">Review CSV payments</h3>
            <p className="phase-muted">{plan.rows.length} rows ready to review · {plan.skipped} invalid, unsupported or verification rows excluded.</p>
            <p className="phase-muted">Possible duplicates are unchecked. Select one only if it is a separate payment.</p>
            {plan.rows.slice(previewPage * 20, previewPage * 20 + 20).map((row, index) => <label className="phase-list-line phase-between" key={previewPage * 20 + index}>
              <input type="checkbox" checked={row.selected} disabled={isImporting || row.blocked} onChange={event => {
                const position = previewPage * 20 + index;
                setPlan({ ...plan, rows: plan.rows.map((item, i) => i === position ? { ...item, selected: event.target.checked } : item) });
              }} />
              <span className="phase-grow">{cleanTransactionNote(row.posting.note) || row.posting.type}{row.blocked ? ' · Reference already used' : row.duplicate ? ' · Possible duplicate' : ''}
                <small className="block phase-muted">{localDate(new Date(row.posting.occurred_at))} · {existingAccounts?.find(item => item.id === row.posting.account_id)?.name ?? [...plan.accounts.values()].find(item => item.id === row.posting.account_id)?.name}</small>
              </span>
              <span>{formatCurrency(row.posting.type === 'expense' ? -row.posting.amount_cents : row.posting.amount_cents, currency, true)}</span>
            </label>)}
            <p className="phase-muted">New accounts: {[...plan.accounts.values()].filter(item => plan.rows.some(row => row.selected && row.posting.account_id === item.id)).map(item => item.name).join(', ') || 'None'}</p>
            <p className="phase-muted">New categories: {[...plan.categories.values()].filter(item => plan.rows.some(row => row.selected && row.posting.category_id === item.id)).map(item => item.name).join(', ') || 'None'}</p>
            <div className="phase-actions">
              <button className="phase-chip" disabled={isImporting} onClick={() => setStep(2)}>Back to mapping</button>
              <button className="phase-chip" disabled={!previewPage} onClick={() => setPreviewPage(previewPage - 1)}>Previous</button>
              <button className="phase-chip" disabled={(previewPage + 1) * 20 >= plan.rows.length} onClick={() => setPreviewPage(previewPage + 1)}>Next</button>
              <button className="phase-chip" disabled={isImporting || masked || !plan.rows.some(row => row.selected)} onClick={() => void savePlan()}>Confirm CSV import</button>
            </div>
          </section>}

          {step === 3 && (
            <div className="flex flex-col items-center justify-center gap-4 py-8">
              <div className="w-16 h-16 rounded-full bg-p-mint-dim flex items-center justify-center text-p-mint border border-p-mint/20 mb-2">
                <CheckCircle2 size={32} />
              </div>
              <h3 className="text-xl font-bold text-p-text">Import Complete</h3>
              <div className="text-center text-sm text-p-text-sub space-y-1">
                <p>Imported <span className="text-p-text font-bold">{importStats.txs}</span> transactions.</p>
                {importStats.newAccounts > 0 && <p>Created <span className="text-p-text font-bold">{importStats.newAccounts}</span> new accounts.</p>}
                {importStats.newCategories > 0 && <p>Created <span className="text-p-text font-bold">{importStats.newCategories}</span> new categories.</p>}
              </div>
              
              <button onClick={() => handleOpenChange(false)} className="p-btn-primary mt-6 w-full">
                View Dashboard
              </button>
            </div>
          )}

        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
