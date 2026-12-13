import { useState, useRef, useEffect, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useController, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  X, Camera, Loader2, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Plus, Users,
  Wallet, CalendarDays, Layers, StickyNote, ChevronRight, Tag, HandCoins, Store, User
} from 'lucide-react';
import { extractSplitGroupId, formatTransactionNote, formatCurrency } from '../lib/utils';
import { powerSync } from '../lib/powersync/db';
import { useAccounts, useCategories, useReceiptPresets } from '../lib/hooks/queries';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { useUIStore } from '../stores/useUIStore';
import { getExpenseOwner } from '../lib/supabase/client';
import { localDate, parseMinorUnits, readNote, writeNote } from '../lib/ledger';
import { insertPosting, moveToTrash, refreshLedger, savePosting, validatePostingReferences, type Posting } from '../lib/transactions';
import { getOwnerPreferences, useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { containsVerification, normalizeMerchant } from '../lib/automation';
import { confirmImports, duplicateFor } from '../lib/automationStore';
import { insertReceipt, prepareReceipt } from '../lib/planning/receipts';
import { v4 as uuidv4 } from 'uuid';
import { scanReceiptImage } from '../lib/ocr/receiptScanner';
import { EntryDialog } from './EntryDialog';
import CategoryPicker from './CategoryPicker';
import { CategoryIcon } from './PhaseUI';
import { useRecentGroups } from '../lib/hooks/useLedger';
import { rankCategories } from '../lib/quickCategories';
import SplitFields from './SplitFields';
import { newSplit, splitDraft, splitEntry } from '../lib/planning/splitDraft';
import { saveSplit } from '../lib/planning/splits';
import { saveFriend } from '../lib/planning/store';
import { SELF, type SharedEntry } from '../lib/sharedMath';
import './split-expenses.css';

// ─── Schemas ────────────────────────────────────────────────────────────────

const expenseSchema = z.object({
  amount: z.number({ error: 'Enter an amount.' }).min(0.01, 'Amount must be greater than 0'),
  type: z.enum(['expense', 'income']),
  // account_id is optional here — validated manually when not in split mode
  account_id: z.string().optional(),
  category_id: z.string().optional(),
  note: z.string(),
  merchant: z.string().trim().max(160).optional(),
  occurred_at: z.string().min(1, 'Date is required'),
  is_loan: z.boolean().default(false),
  borrower_name: z.string().optional(),
}).refine(data => {
  if (data.is_loan && !data.borrower_name) return false;
  return true;
}, { message: 'Borrower name required for loans', path: ['borrower_name'] });

const transferSchema = z.object({
  amount: z.number({ error: 'Enter an amount.' }).min(0.01, 'Amount must be greater than 0'),
  from_account_id: z.string().min(1, 'Source account is required'),
  to_account_id: z.string().min(1, 'Destination account is required'),
  note: z.string().optional(),
  occurred_at: z.string().min(1, 'Date is required'),
}).refine(data => data.from_account_id !== data.to_account_id, {
  message: 'Source and destination must be different accounts',
  path: ['to_account_id'],
});

// ─── Split Leg Type ──────────────────────────────────────────────────────────

type SplitLeg = { id: string; accountId: string; amount: string };

// ─── Component ───────────────────────────────────────────────────────────────

export default function AddExpenseModal({
  open, onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: accounts } = useAccounts();
  const { data: categories } = useCategories();
  const { pinnedCategories } = useOwnerPreferences();
  const recent = useRecentGroups();
  const { data: presets } = useReceiptPresets();
  const queryClient = useQueryClient();
  const { currency, defaultAccountId, editingTransactionId, setEditingTransactionId } = useUIStore();
  const { advancedDraft, setNotice } = useUIStore();
  const submitting = useRef(false);
  const receiptReviewed = useRef(false);
  const [scannedReceipt, setScannedReceipt] = useState<File>();
  const [keepReceipt, setKeepReceipt] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [mode, setMode] = useState<'expense' | 'income' | 'transfer'>(advancedDraft?.type ?? 'expense');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Split across accounts state ─────────────────────────────────────────
  const [isSplit, setIsSplit] = useState(false);
  const [splitLegs, setSplitLegs] = useState<SplitLeg[]>([]);
  const [splitSubmitting, setSplitSubmitting] = useState(false);

  // ── Split with others state ──────────────────────────────────────────────
  const [isSplitWithOthers, setIsSplitWithOthers] = useState(advancedDraft?.openSplit ?? false);
  const owner = useOwnerStore(state => state.owner);
  const [friendsDraft, setFriendsDraft] = useState(newSplit);
  const [formError, setFormError] = useState('');
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());

  // ── Edit query ──────────────────────────────────────────────────────────
  const { data: editingTx } = useQuery({
    queryKey: ['transactions', 'edit', owner, editingTransactionId],
    queryFn: async () => {
      if (!editingTransactionId) return null;
      return powerSync.getOptional<any>('SELECT * FROM transactions WHERE id = ? AND user_id=?', [editingTransactionId, owner]);
    },
    enabled: !!editingTransactionId && open,
  });

  // ── Split siblings query ─────────────────────────────────────────────────
  // Determines if the transaction being edited is part of a split payment across accounts
  // by checking if multiple expense rows share the same debt_id (used as split group id).
  const { data: splitSiblings } = useQuery({
    queryKey: ['transactions', 'split-siblings', editingTx?.id],
    queryFn: async () => {
      const paymentGroup = readNote(editingTx?.note).fields['payment-split']?.[0];
      if (paymentGroup) return powerSync.getAll<any>(
        "SELECT t.*, a.name AS account_name FROM transactions t LEFT JOIN accounts a ON t.account_id=a.id WHERE t.user_id=? AND t.note LIKE ? ORDER BY t.created_at,t.id",
        [editingTx.user_id, '%[payment-split:' + paymentGroup + ']%']
      );
      if (
        !editingTx?.debt_id ||
        editingTx?.type === 'transfer_out' ||
        editingTx?.type === 'transfer_in'
      ) return [];
      // Do not consider it a multi-account split if note has [split:] or debt_id is in debts table
      if (extractSplitGroupId(editingTx?.note)) return [];
      const debtExists = await powerSync.getOptional<any>('SELECT id FROM debts WHERE id = ?', [editingTx.debt_id]);
      if (debtExists) return [];
      return powerSync.getAll<any>(
        `SELECT t.*, a.name as account_name FROM transactions t
         LEFT JOIN accounts a ON t.account_id = a.id
         WHERE t.debt_id = ? AND t.type = 'expense'
         ORDER BY t.amount_cents DESC`,
        [editingTx.debt_id]
      );
    },
    enabled: !!editingTx && open,
  });

  const editFields = readNote(editingTx?.note).fields;
  const editBillId = editFields['shared-personal']?.[0] ?? editFields['shared-cash']?.[0];
  const isEditingSplit = (splitSiblings?.length ?? 0) > 1;

  // ── Expense / income form ───────────────────────────────────────────────
  const {
    control, register, handleSubmit, setValue, reset, getValues, setError,
    formState: { errors, isSubmitting },
  } = useForm<any>({
    resolver: zodResolver(expenseSchema),
    defaultValues: {
      type: 'expense',
      occurred_at: localDate(),
      is_loan: false,
    },
  });

  // ── Transfer form ───────────────────────────────────────────────────────
  const {
    register: tReg,
    handleSubmit: tHandleSubmit,
    reset: tReset,
    formState: { errors: tErrors, isSubmitting: tIsSubmitting },
  } = useForm<any>({
    resolver: zodResolver(transferSchema),
    defaultValues: {
      occurred_at: localDate(),
    },
  });

  const [isLoan, watchedAmount] = useWatch({ control, name: ['is_loan', 'amount'] });
  const { field: categoryField } = useController({ control, name: 'category_id', defaultValue: '' });
  const selectedCategory = categoryField.value;

  // ── Split across accounts computed values ───────────────────────────────
  const splitTotal = splitLegs.reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0);
  const splitRemainder = Math.round(((watchedAmount || 0) - splitTotal) * 100) / 100;
  const isSplitBalanced = Math.abs(splitRemainder) < 0.01;

  // ── Split with others computed values ────────────────────────────────────
  const addSplitLeg = () =>
    setSplitLegs(prev => [...prev, { id: uuidv4(), accountId: '', amount: '' }]);

  const removeSplitLeg = (legId: string) =>
    setSplitLegs(prev => prev.filter(l => l.id !== legId));

  const updateSplitLeg = (legId: string, field: 'accountId' | 'amount', value: string) =>
    setSplitLegs(prev => prev.map(l => l.id === legId ? { ...l, [field]: value } : l));

  const resetSplitState = useCallback(() => {
    setIsSplit(false);
    setSplitLegs([]);
  }, []);

  const getDefaultExpenseValues = useCallback(() => {
    const firstId = accounts && accounts.length > 0 ? (accounts[0] as any).id : '';
    const acctId = accounts?.some(account => account.id === defaultAccountId) ? defaultAccountId ?? firstId : firstId;
    return {
      amount: advancedDraft?.amount && parseMinorUnits(advancedDraft.amount) ? Number(advancedDraft.amount) : undefined,
      type: advancedDraft?.type === 'income' ? 'income' as const : 'expense' as const,
      account_id: advancedDraft?.accountId || acctId,
      category_id: advancedDraft?.categoryId ?? '',
      note: advancedDraft?.note ?? '',
      merchant: '',
      occurred_at: localDate(),
      is_loan: false,
      borrower_name: '',
    };
  }, [accounts, defaultAccountId, advancedDraft]);

  const getDefaultTransferValues = useCallback(() => {
    const firstId = accounts && accounts.length > 0 ? (accounts[0] as any).id : '';
    const acctId = defaultAccountId || firstId;
    return {
      amount: advancedDraft?.type === 'transfer' ? Number(advancedDraft.amount) : undefined,
      from_account_id: advancedDraft?.accountId || acctId,
      to_account_id: advancedDraft?.toAccount ?? '',
      note: advancedDraft?.note ?? '',
      occurred_at: localDate(),
    };
  }, [accounts, defaultAccountId, advancedDraft]);

  const resetToNew = useCallback(() => {
    receiptReviewed.current = false;
    setScannedReceipt(undefined);
    setKeepReceipt(false);
    setEditingTransactionId(null);
    setMode('expense');
    setOperationId(crypto.randomUUID());
    resetSplitState();
    setIsSplitWithOthers(false);
    setFriendsDraft(newSplit());
    setFormError('');
    reset(getDefaultExpenseValues());
    tReset(getDefaultTransferValues());
    if (fileInputRef.current) fileInputRef.current.value = '';
    setOcrLoading(false);
  }, [setEditingTransactionId, resetSplitState, reset, getDefaultExpenseValues, tReset, getDefaultTransferValues]);

  const toggleSplit = () => {
    if (!isSplit) {
      const currentAcctId = getValues('account_id') || '';
      setSplitLegs([
        { id: uuidv4(), accountId: currentAcctId, amount: '' },
        { id: uuidv4(), accountId: '', amount: '' },
      ]);
      setIsSplit(true);
    } else {
      setSplitLegs([]);
      setIsSplit(false);
    }
  };

  // Keep expense form type in sync with mode tab
  useEffect(() => {
    if (mode !== 'transfer') setValue('type', mode);
  }, [mode, setValue]);

  // Populate forms when editing an existing transaction or reset when opening clean
  useEffect(() => {
    if (!open) return;

    (async () => {
      if (editingTx) {
        const labelledMerchant = readNote(editingTx.note).fields.merchant?.[0] ?? '';
        const isTransfer = editingTx.type === 'transfer_out' || editingTx.type === 'transfer_in';
        if (isTransfer) {
          setMode('transfer');
          const groupId = readNote(editingTx.note).fields.transfer?.[0];
          const transferLegs = await powerSync.getAll<Posting>(
            "SELECT * FROM transactions WHERE user_id=? AND type IN ('transfer_in','transfer_out') AND ((? IS NOT NULL AND debt_id=?) OR note LIKE ?)",
            [editingTx.user_id, editingTx.debt_id, editingTx.debt_id, '%[transfer:' + groupId + ']%']
          );
          tReset({
            amount: editingTx.amount_cents / 100,
            from_account_id: transferLegs.find(row => row.type === 'transfer_out')?.account_id ?? '',
            to_account_id: transferLegs.find(row => row.type === 'transfer_in')?.account_id ?? '',
            note: readNote(editingTx.note).text,
            occurred_at: localDate(new Date(editingTx.occurred_at)),
          });
        } else {
          if (editBillId) {
            const row = await powerSync.getOptional<{ payload: string }>('SELECT payload FROM shared_activity WHERE id=? AND user_id=?', [editBillId, owner]);
            if (!row) { setFormError('The shared expense is still syncing. Open it again after sync.'); return; }
            const bill = JSON.parse(row.payload) as SharedEntry;
            if (bill.kind !== 'bill') { setFormError('Open Friends to correct this shared adjustment.'); return; }
            setIsSplitWithOthers(true);
            setFriendsDraft(splitDraft(bill));
            setMode('expense');
            reset({ amount: bill.amount / 100, type: 'expense', account_id: bill.account ?? getDefaultExpenseValues().account_id,
              category_id: bill.category ?? '', note: bill.title, merchant: labelledMerchant, occurred_at: localDate(new Date(editingTx.occurred_at)), is_loan: false });
            return;
          }
          setIsSplitWithOthers(false);
          setFriendsDraft(newSplit());
          // Check if debt_id belongs to an actual debt record vs a split/transfer group UUID
          const debtRow = editingTx.debt_id
            ? await powerSync.getOptional<any>('SELECT id, borrower_name FROM debts WHERE id = ?', [editingTx.debt_id])
            : null;
          const isActualLoan = !!debtRow;

          setMode(editingTx.type as 'expense' | 'income');
          reset({
            amount: editingTx.amount_cents / 100,
            type: editingTx.type,
            account_id: editingTx.account_id,
            category_id: editingTx.category_id || '',
            note: formatTransactionNote(editingTx.note, debtRow?.borrower_name),
            merchant: labelledMerchant,
            occurred_at: localDate(new Date(editingTx.occurred_at)),
            is_loan: isActualLoan,
            borrower_name: debtRow?.borrower_name ?? '',
          });
        }
      } else if (!editingTransactionId) {
        setIsSplitWithOthers(advancedDraft?.openSplit ?? false);
        reset(getDefaultExpenseValues());
        tReset(getDefaultTransferValues());
      }
    })();
  }, [editingTx, editBillId, owner, open, editingTransactionId, reset, tReset, getDefaultExpenseValues, getDefaultTransferValues, advancedDraft?.openSplit]);

  // ── Submit split payment ────────────────────────────────────────────────
  const onSplitSubmit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      setSplitSubmitting(true);
      const userId = await getExpenseOwner();
      if (!userId) throw new Error('Not authenticated');

      const formValues = getValues();

      // Validate total amount
      if (!formValues.amount || formValues.amount <= 0) {
        setFormError('Please enter a valid total amount.');
        return;
      }
      // Validate note
      if (!formValues.note) {
        setFormError('A note is required for the split payment.');
        return;
      }
      // Validate all legs have account + amount
      const invalidLeg = splitLegs.find(l => !l.accountId || parseMinorUnits(l.amount) === null);
      if (invalidLeg) {
        setFormError('Every split leg must have an account selected and a valid amount.');
        return;
      }
      // Validate amounts sum to total
      if (splitLegs.reduce((sum, leg) => sum + (parseMinorUnits(leg.amount) ?? 0), 0) !== parseMinorUnits(String(formValues.amount))) {
        setFormError(
          splitRemainder > 0
            ? `Amounts don't cover the total. Remaining: ${currency}${splitRemainder.toFixed(2)}`
            : `Amounts exceed the total by: ${currency}${Math.abs(splitRemainder).toFixed(2)}`
        );
        return;
      }
      // Validate no duplicate accounts
      const accountIds = splitLegs.map(l => l.accountId);
      if (new Set(accountIds).size !== accountIds.length) {
        setFormError('Each split leg must use a different account.');
        return;
      }

      const splitGroupId = uuidv4();
      const note = writeNote(formValues.note, { 'payment-split': [splitGroupId], ...draftFields() });
      const now = new Date().toISOString();
      await powerSync.writeTransaction(async tx => {
        for (const leg of splitLegs) {
          const posting: Posting = { id: uuidv4(), user_id: userId, type: 'expense', amount_cents: parseMinorUnits(leg.amount)!,
            account_id: leg.accountId, category_id: formValues.category_id || null, debt_id: null, note,
            occurred_at: dateFromInput(formValues.occurred_at), created_at: now };
          await validatePostingReferences(tx, posting, true);
          await insertPosting(tx, posting);
        }
      });
      completeDraft();
      void refreshLedger(queryClient);
      resetToNew();
      onOpenChange(false);
    } catch {
      setFormError('Could not save the split. Check the payment accounts and amounts.');
    } finally {
      submitting.current = false;
      setSplitSubmitting(false);
    }
  };

  // ── Submit expense / income ─────────────────────────────────────────────
  function draftFields(): Record<string, string[]> {
    const fields: Record<string, string[]> = {};
    if (advancedDraft?.method) fields.method = [advancedDraft.method.trim()];
    const merchant = getValues('merchant')?.trim();
    if (merchant !== undefined) fields.merchant = merchant ? [merchant] : [];
    return fields;
  }

  function completeDraft() {
    if (advancedDraft && useOwnerStore.getState().entries[useOwnerStore.getState().owner]?.draft?.id === advancedDraft.id) {
      useOwnerStore.getState().update({ draft: undefined });
    }
  }

  function dateFromInput(day: string) {
    if (editingTx && day === localDate(new Date(editingTx.occurred_at))) return editingTx.occurred_at;
    if (!editingTx && day === localDate()) return new Date().toISOString();
    return new Date(day + 'T12:00:00+05:30').toISOString();
  }

  const onSubmit = async (data: any) => {
    // Validate account when not in split mode
    if (!data.account_id && (!isSplitWithOthers || friendsDraft.payer === SELF)) {
      setError('account_id', { message: 'Choose an account.' }, { shouldFocus: true });
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    try {
      const userId = await getExpenseOwner();
      if (!userId) throw new Error('Not authenticated');

      const amount_cents = parseMinorUnits(String(data.amount));
      setFormError('');
      if (!amount_cents) throw new Error('Use a positive amount with at most two decimal places.');
      if (isSplitWithOthers || editBillId) {
        const ordinary = !isSplitWithOthers;
        const entry = ordinary ? { ...friendsDraft.original!, title: data.note.trim() || 'Expense', amount: amount_cents, account: data.account_id || null,
          category: data.category_id || null } : splitEntry(amount_cents, friendsDraft, data.note, data.account_id, data.category_id);
        await saveSplit(userId, { id: editBillId ?? operationId, day: data.occurred_at, entry, editing: !!editBillId,
          originalId: !editBillId ? editingTransactionId ?? undefined : undefined, ordinary });
        completeDraft();
        void refreshLedger(queryClient);
        resetToNew();
        onOpenChange(false);
        return;
      }
      const previous = readNote(editingTx?.note).fields;
      if (previous.reconcile || previous.subscription || previous.refund || previous.split || previous['friend-paid'] || previous['shared-personal'] || previous['shared-cash'] ||
          previous['shared-refund'] || previous['shared-settlement'] || previous['saving-transfer'] || (editingTransactionId && await powerSync.getOptional(
        "SELECT id FROM transactions WHERE user_id=? AND type='income' AND instr(note,?)>0 LIMIT 1", [userId, '[refund:' + editingTransactionId + ']']))) {
        throw new Error('Open the related transaction, subscription, or reconciliation history to review this posting.');
      }
      if (!amount_cents) throw new Error('Use a positive amount with at most two decimal places.');
      const posting: Posting = { id: advancedDraft?.id ?? uuidv4(), user_id: userId, type: data.type,
        amount_cents, account_id: data.account_id, category_id: data.category_id || null, debt_id: null,
        note: writeNote(data.note, draftFields()), occurred_at: dateFromInput(data.occurred_at), created_at: new Date().toISOString() };
      if (!editingTransactionId && !data.is_loan) {
        if (receiptReviewed.current) {
          const duplicate = await duplicateFor(powerSync, posting);
          if (duplicate && !confirm('A similar payment exists. Confirm that this receipt is a separate payment.')) return;
          const receipt = keepReceipt && scannedReceipt ? await prepareReceipt(scannedReceipt) : null;
          await confirmImports([posting], new Set(duplicate ? [posting.id] : []), undefined,
            receipt ? tx => insertReceipt(tx, userId, posting.id, crypto.randomUUID(), receipt) : undefined);
        } else await savePosting(posting);
      } else {
        const lenderOrBorrower = !editingTransactionId && data.is_loan && data.borrower_name
          ? await saveFriend(userId, crypto.randomUUID(), data.borrower_name, true) : null;
        await powerSync.writeTransaction(async tx => {
          await validatePostingReferences(tx, posting);
          if (editingTx?.type === 'income' && editingTx.debt_id) throw new Error('Record corrections through the linked loan.');
          if (editingTransactionId && (data.type !== 'expense' || data.is_loan) && await tx.getOptional(
            'SELECT id FROM event_links WHERE user_id=? AND transaction_id=?', [userId, editingTransactionId])) {
            throw new Error('Unlink this expense from its event before changing its type.');
          }
          const keepLegacyDebt = async (debt: string) => {
            if (await tx.getOptional('SELECT id FROM friend_legacy_links WHERE user_id=? AND debt_id=?', [userId, debt])) {
              throw new Error('Unlink this legacy balance in Friends before removing its loan.');
            }
          };
          let debt_id = null;

          const borrower = data.borrower_name?.trim();
          const rawNote = readNote(data.note).text;
          const fields = { ...readNote(editingTx?.note).fields, ...draftFields() };
          const finalText = (data.is_loan && borrower)
            ? (rawNote.toLowerCase().includes(borrower.toLowerCase())
                ? rawNote
                : `${rawNote} (${borrower})`)
            : rawNote;
          const finalNote = writeNote(finalText, fields);

          if (editingTransactionId) {
            await tx.execute(
              `UPDATE transactions SET amount_cents=?, type=?, occurred_at=?, account_id=?, category_id=?, note=? WHERE id=?`,
              [amount_cents, data.type, posting.occurred_at, data.account_id, data.category_id || null, finalNote, editingTransactionId]
            );
            // Keep the linked debt record in sync if this is a loan transaction
            if (editingTx?.debt_id) {
              const existingDebt = await tx.getOptional<any>(
                'SELECT id, original_amount_cents, balance_remaining_cents FROM debts WHERE id = ?',
                [editingTx.debt_id]
              );
              if (existingDebt) {
                if (data.is_loan) {
                  const repaid = Math.max(0, existingDebt.original_amount_cents - existingDebt.balance_remaining_cents);
                  if (amount_cents < repaid) throw new Error('The loan cannot be smaller than recorded repayments.');
                  const newBalance = amount_cents - repaid;
                  await tx.execute(
                    'UPDATE debts SET borrower_name = ?, original_amount_cents = ?, balance_remaining_cents = ? WHERE id = ?',
                    [data.borrower_name || '', amount_cents, newBalance, editingTx.debt_id]
                  );
                } else {
                  if (existingDebt.original_amount_cents !== existingDebt.balance_remaining_cents) throw new Error('Keep the original loan when it has repayments.');
                  await keepLegacyDebt(editingTx.debt_id);
                  // Convert an unrepaid loan back to ordinary spending.
                  await tx.execute('UPDATE transactions SET debt_id = NULL WHERE debt_id = ?', [editingTx.debt_id]);
                  await tx.execute('DELETE FROM debts WHERE id = ?', [editingTx.debt_id]);
                }
              }
            } else if (data.is_loan && data.borrower_name) {
              // Converted a standard transaction into a loan
              debt_id = uuidv4();
              await tx.execute(
                `INSERT INTO debts (id, user_id, borrower_name, original_amount_cents, balance_remaining_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
                [debt_id, userId, data.borrower_name, amount_cents, amount_cents, new Date().toISOString()],
              );
              await tx.execute('UPDATE transactions SET debt_id = ? WHERE id = ?', [debt_id, editingTransactionId]);
            }
          } else {
            if (data.is_loan && data.borrower_name) {
              debt_id = uuidv4();
              await tx.execute(
                `INSERT INTO debts (id, user_id, borrower_name, original_amount_cents, balance_remaining_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
                [debt_id, userId, lenderOrBorrower?.name ?? data.borrower_name, amount_cents, data.type === 'income' ? -amount_cents : amount_cents, new Date().toISOString()],
              );
              if (lenderOrBorrower) await tx.execute('INSERT INTO friend_legacy_links (id,user_id,friend_id,debt_id) VALUES (?,?,?,?)',
                [uuidv4(), userId, lenderOrBorrower.id, debt_id]);
            }
            await tx.execute(
              `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [uuidv4(), userId, amount_cents, data.type, posting.occurred_at, data.account_id, data.category_id || null, debt_id, finalNote, new Date().toISOString()],
            );
          }

        });
      }
      completeDraft();
      void refreshLedger(queryClient);
      resetToNew();
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save transaction.');
    } finally {
      submitting.current = false;
    }
  };

  // ── Submit transfer ─────────────────────────────────────────────────────
  const onTransferSubmit = async (data: any) => {
    if (readNote(editingTx?.note).fields['saving-transfer']) { setFormError('Correct this transfer from its savings timeline.'); return; }
    if (submitting.current) return;
    submitting.current = true;
    try {
      const owner = await getExpenseOwner();
      const amount = parseMinorUnits(String(data.amount));
      if (!owner || !amount || data.from_account_id === data.to_account_id) throw new Error();
      const group = uuidv4();
      const existing: Posting[] | undefined = editingTx ? await powerSync.getAll<Posting>(
        "SELECT * FROM transactions WHERE user_id=? AND type IN ('transfer_in','transfer_out') AND ((? IS NOT NULL AND debt_id=?) OR note LIKE ?)",
        [owner, editingTx.debt_id, editingTx.debt_id, '%[transfer:' + readNote(editingTx.note).fields.transfer?.[0] + ']%']
      ) : undefined;
      const note = writeNote(data.note || 'Transfer', { ...readNote(editingTx?.note).fields, transfer: [group] });
      const now = new Date().toISOString();
      if (editingTx && (!existing || existing.length !== 2)) throw new Error();
      await powerSync.writeTransaction(async tx => {
        for (const [type, accountId] of [['transfer_out', data.from_account_id], ['transfer_in', data.to_account_id]]) {
          const old = existing ? existing.find(row => row.type === type) : undefined;
          const posting: Posting = { id: old?.id ?? uuidv4(), type, account_id: accountId, user_id: owner,
            category_id: null, debt_id: null, amount_cents: amount, occurred_at: dateFromInput(data.occurred_at), created_at: old?.created_at ?? now, note };
          await validatePostingReferences(tx, posting);
          if (old) {
            await tx.execute('UPDATE transactions SET account_id=?, amount_cents=?, occurred_at=?, debt_id=NULL, note=? WHERE id=? AND user_id=?',
              [accountId, amount, posting.occurred_at, note, old.id, owner]);
          } else await insertPosting(tx, posting);
        }
      });
      completeDraft();
      void refreshLedger(queryClient);
      resetToNew();
      onOpenChange(false);
    } catch {
      setFormError('Could not save the transfer. Check both accounts and the amount.');
    } finally {
      submitting.current = false;
    }
  };

  // ── OCR ─────────────────────────────────────────────────────────────────
  const handleScanReceipt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScannedReceipt(undefined);
    setKeepReceipt(false);
    setOcrLoading(true);
    try {
      const result = await scanReceiptImage(file, presets ?? []);
      if (containsVerification(result.rawText)) { setFormError('Verification messages cannot be imported.'); return; }
      receiptReviewed.current = true;
      setScannedReceipt(file);
      if (result.amount !== null) setValue('amount', result.amount, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
      if (result.occurred_at) setValue('occurred_at', result.occurred_at);
      if (result.note) { setValue('note', result.note); setValue('merchant', result.note.slice(0, 160)); }
      const mapped = getOwnerPreferences().merchantRules?.[normalizeMerchant(result.note ?? '')];
      const category = categories?.find(item => item.id === (mapped ?? result.category_id));
      if (category && !getValues('category_id')) setValue('category_id', category.id);
    } catch {
      setFormError('The receipt could not be read. Enter its details manually.');
    } finally {
      setOcrLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // ── Delete ───────────────────────────────────────────────────────────────
  const handleDelete = async () => {
    if (!editingTransactionId || !editingTx || !confirm('Move this transaction and linked postings to Trash?')) return;
    try {
      const owner = await getExpenseOwner();
      if (!owner) return;
      const fields = readNote(editingTx.note).fields;
      const transfer = ['transfer_in','transfer_out'].includes(editingTx.type);
      const id = transfer && (fields.transfer?.[0] || editingTx.debt_id) ? 'transfer:' + (fields.transfer?.[0] || editingTx.debt_id)
        : fields.split?.[0] ? 'shared:' + fields.split[0]
        : fields['payment-split']?.[0] || isEditingSplit ? 'payment:' + (fields['payment-split']?.[0] || editingTx.debt_id)
        : 'row:' + editingTx.id;
      const batch = await moveToTrash(owner, [id]);
      setNotice({ text: 'Moved to Trash.', undoBatch: batch });
      void refreshLedger(queryClient);
      resetToNew();
      onOpenChange(false);
    } catch {
      setFormError('This record could not move to Trash. Loan or settlement records with linked balances remain in the ledger.');
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────
  const transfer = mode === 'transfer';
  const bind = transfer ? tReg : register;
  const issues = transfer ? tErrors : errors;
  const currentCategory = categories?.find(category => category.id === selectedCategory);
  const ranked = rankCategories(categories ?? [], pinnedCategories, recent.data?.categories ?? []);
  const busy = isSubmitting || tIsSubmitting || splitSubmitting || ocrLoading;
  const saving = isSubmitting || tIsSubmitting || splitSubmitting;
  const showAccount = !isSplit && (!isSplitWithOthers || friendsDraft.payer === SELF || !friendsDraft.payer);
  const canShare = !isSplit && mode === 'expense' && (!editingTx?.debt_id || editBillId);
  const allowMultiple = !editingTransactionId && !isSplitWithOthers && mode === 'expense';
  const allowLoan = !isSplit && !isSplitWithOthers && !editBillId;
  const action = editingTransactionId ? 'Save Changes' : transfer ? 'Transfer' : isSplit ? 'Save Split Payment'
    : isSplitWithOthers ? 'Save Split Expense' : 'Save Transaction';

  function accountField(id: string, label: string, field: string) {
    return <>
      <label className="entry-row" htmlFor={id}>
        <Wallet size={18} aria-hidden />{label}
        <select id={id} aria-invalid={!!issues[field]} aria-describedby={issues[field] ? id + '-error' : undefined} {...bind(field)}>
          <option value="">Select account</option>
          {accounts?.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
      </label>
      {issues[field] && <p id={id + '-error'} role="alert" className="phase-negative">{issues[field]?.message?.toString()}</p>}
    </>;
  }

  function changeType(type: typeof mode) {
    if (mode === type) return;
    setMode(type);
    setFormError('');
    if (isSplit) resetSplitState();
    if (type !== 'expense') setIsSplitWithOthers(false);
    if (!editingTransactionId) setValue('is_loan', false);
  }

  const fieldId = transfer ? 'transfer' : 'tx';
  return <Dialog.Root open={open} onOpenChange={next => {
    if (submitting.current) return;
    if (!next) resetToNew();
    onOpenChange(next);
  }}>
    <EntryDialog title={editingTransactionId ? 'Edit Transaction' : 'New Transaction'}
      description="Log expenses, income, transfers and shared payments.">
      {isEditingSplit ? (
        <div className="entry-scroll">
          <p className="entry-caption">Split payment</p>
          <p className="entry-amount">{formatCurrency(splitSiblings?.reduce((sum, leg) => sum + leg.amount_cents, 0) ?? 0, currency)}</p>
          {splitSiblings?.map(leg => <div key={leg.id} className="entry-share"><span>{leg.account_name}</span>
            <span className="phase-money">{formatCurrency(leg.amount_cents, currency)}</span></div>)}
          <div className="entry-row">Note<span>{readNote(editingTx?.note).text}</span></div>
          <div className="entry-row">Date<span>{localDate(new Date(editingTx.occurred_at))}</span></div>
          <button type="button" onClick={handleDelete} className="entry-delete">Delete Split Payment</button>
        </div>
      ) : (
        <form className="entry-form" key={fieldId} onSubmit={event => {
          event.preventDefault();
          if (busy) return;
          setFormError('');
          if (isSplit) void onSplitSubmit();
          else if (transfer) void tHandleSubmit(onTransferSubmit)(event);
          else void handleSubmit(onSubmit)(event);
        }}>
          <div className="entry-scroll">
            {(!editingTransactionId || (!transfer && !editBillId)) && (
              <div className="entry-mode" role="group" aria-label="Transaction type">
                {(['expense', 'income', 'transfer'] as const).map(type => type === 'transfer' && editingTransactionId ? null :
                  <button type="button" key={type} aria-pressed={type === mode} disabled={busy} onClick={() => changeType(type)}>
                    {type === 'expense' ? <ArrowUpRight size={16} aria-hidden /> : type === 'income'
                      ? <ArrowDownLeft size={16} aria-hidden /> : <ArrowLeftRight size={16} aria-hidden />}
                    {type[0].toUpperCase() + type.slice(1)}
                  </button>)}
              </div>
            )}

            <label htmlFor={fieldId + '-amount'} className="entry-amount">
              <span className="sr-only">Amount</span>
              <span aria-hidden>{currency}</span>
              <input id={fieldId + '-amount'} type="number" inputMode="decimal" step="0.01" placeholder="0.00"
                aria-invalid={!!issues.amount} aria-describedby={issues.amount ? 'entry-amount-error' : undefined}
                {...bind('amount', { valueAsNumber: true })} />
            </label>
            {issues.amount && <p role="alert" id="entry-amount-error" className="phase-negative">{issues.amount.message?.toString()}</p>}

            {transfer ? <>
              {accountField('transfer-from-account', 'From account', 'from_account_id')}
              {accountField('transfer-to-account', 'To account', 'to_account_id')}
            </> : <>
              {!!ranked.length && <CategoryPicker categories={ranked} value={selectedCategory} onChange={categoryField.onChange} allowNone>
                <button type="button" className="entry-row" ref={categoryField.ref}>
                  {currentCategory ? <CategoryIcon {...currentCategory} /> : <Tag size={18} aria-hidden />}
                  Category<span>{currentCategory?.name || 'No category'}</span><ChevronRight size={17} aria-hidden />
                </button>
              </CategoryPicker>}
              {showAccount && accountField('tx-account', 'Account', 'account_id')}
            </>}

            <label className="entry-row" htmlFor={fieldId + '-date'}><CalendarDays size={18} aria-hidden />Date
              <input id={fieldId + '-date'} type="date" required {...bind('occurred_at')} />
            </label>
            {issues.occurred_at && <p role="alert" className="phase-negative">{issues.occurred_at.message?.toString()}</p>}
            <label className="entry-row" htmlFor={fieldId + '-note'}><StickyNote size={18} aria-hidden />Note
              <input id={fieldId + '-note'} type="text" placeholder={isSplit ? 'Required' : 'Add a description'} required={isSplit}
                aria-invalid={!!issues.note} {...bind('note')} />
            </label>
            {issues.note && <p role="alert" className="phase-negative">{issues.note.message?.toString()}</p>}

            {!transfer && <>
              {canShare && <label className="entry-row">
                <Users size={18} aria-hidden />Split with friends
                <input type="checkbox" role="switch" checked={isSplitWithOthers} onChange={event => {
                  setIsSplitWithOthers(event.target.checked);
                  setValue('is_loan', false);
                  setFormError('');
                }} />
              </label>}
              {isSplitWithOthers && <SplitFields owner={owner} amount={parseMinorUnits(String(watchedAmount))}
                draft={friendsDraft} change={setFriendsDraft} currency={currency} />}

              {allowMultiple && <label className="entry-row">
                <Layers size={18} aria-hidden />Split across accounts
                <input role="switch" type="checkbox" checked={isSplit} onChange={() => { toggleSplit(); setValue('is_loan', false); setFormError(''); }} />
              </label>}
              {isSplit && <section className="entry-legs" aria-label="Split across accounts">
                <p className={isSplitBalanced ? 'phase-positive' : 'phase-negative'} role="status">
                  {isSplitBalanced ? 'Balanced' : splitRemainder > 0
                    ? formatCurrency(Math.round(splitRemainder * 100), currency) + ' remaining'
                    : formatCurrency(Math.round(-splitRemainder * 100), currency) + ' over'}
                </p>
                {splitLegs.map((leg, index) => (
                  <div className="entry-leg" key={leg.id}>
                    <select aria-label={'Account ' + (index + 1)} required value={leg.accountId}
                      onChange={event => updateSplitLeg(leg.id, 'accountId', event.target.value)}>
                      <option value="">Account {index + 1}</option>
                      {accounts?.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                    </select>
                    <input type="number" inputMode="decimal" step="0.01" placeholder={currency + '0.00'} required
                      aria-label={'Amount for account ' + (index + 1)} value={leg.amount}
                      onChange={event => updateSplitLeg(leg.id, 'amount', event.target.value)} />
                    {splitLegs.length > 2 && <button type="button" className="phase-icon-button"
                      aria-label={'Remove account ' + (index + 1)} onClick={() => removeSplitLeg(leg.id)}><X size={18} aria-hidden /></button>}
                  </div>
                ))}
                <button type="button" className="entry-choice entry-people" onClick={addSplitLeg}><Plus size={18} aria-hidden />Add account</button>
              </section>}

              {allowLoan && <label className="entry-row">
                <HandCoins size={18} aria-hidden />{mode === 'income' ? 'Money I borrowed' : 'Money I lent'}
                <input role="switch" type="checkbox" checked={!!isLoan} onChange={event => setValue('is_loan', event.target.checked)} />
              </label>}
              {isLoan && allowLoan && <>
                <label className="entry-row" htmlFor="tx-loan-friend">
                  <User size={18} aria-hidden />{mode === 'income' ? 'Lender' : 'Borrower'}
                  <input id="tx-loan-friend" type="text" placeholder="Enter name" required {...register('borrower_name')} />
                </label>
                {errors.borrower_name && <p role="alert" className="phase-negative">{errors.borrower_name.message?.toString()}</p>}
              </>}
              {mode === 'expense' && !isSplitWithOthers && !editBillId && <label className="entry-row" htmlFor="tx-merchant">
                <Store size={18} aria-hidden />Merchant
                <input id="tx-merchant" type="text" maxLength={160} placeholder="Optional" {...register('merchant')} />
              </label>}
              {scannedReceipt && !editingTransactionId && !isLoan && !isSplit && !isSplitWithOthers && <label className="entry-row">
                <Camera size={18} aria-hidden />Keep scanned receipt on this device
                <input type="checkbox" role="switch" checked={keepReceipt} onChange={event => setKeepReceipt(event.target.checked)} />
              </label>}
            </>}
            {editingTransactionId && <button type="button" disabled={busy} onClick={handleDelete} className="entry-delete">
              {transfer ? 'Delete Transfer' : 'Delete Transaction'}
            </button>}
          </div>
          {formError && <p className="entry-error phase-negative" role="alert">{formError}</p>}
          <div className="entry-actions">
            {!isSplit && !transfer && <>
              <button type="button" aria-label="Scan receipt" className="phase-icon-button" disabled={busy}
                onClick={() => fileInputRef.current?.click()}>
                {ocrLoading ? <Loader2 size={20} className="animate-spin" /> : <Camera size={20} />}
              </button>
              <input type="file" accept="image/*" capture="environment" ref={fileInputRef} onChange={handleScanReceipt} hidden />
            </>}
            <button type="submit" disabled={busy || (!!editingTransactionId && (!editingTx || !splitSiblings)) || (!!editBillId && !friendsDraft.original)}
              className="phase-save">{saving ? 'Saving…' : action}</button>
          </div>
        </form>
      )}
    </EntryDialog>
  </Dialog.Root>;
}
