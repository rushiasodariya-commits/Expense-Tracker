import { useState, useRef, useEffect, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  X, Camera, Loader2, ArrowDownRight, ArrowUpRight, ArrowLeftRight, Plus, Users, Calculator, Trash2
} from 'lucide-react';
import { formatCurrency, cleanTransactionNote, extractSplitGroupId, formatTransactionNote } from '../lib/utils';
import { powerSync } from '../lib/powersync/db';
import { useAccounts, useCategories, useReceiptPresets } from '../lib/hooks/queries';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { useUIStore } from '../stores/useUIStore';
import { getExpenseOwner } from '../lib/supabase/client';
import { allocateEqual, localDate, parseMinorUnits, readNote, writeNote } from '../lib/ledger';
import { assertPostingCanDetach, insertPosting, moveToTrash, refreshLedger, savePosting, validatePostingReferences, type Posting } from '../lib/transactions';
import { getOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { containsVerification, normalizeMerchant } from '../lib/automation';
import { confirmImports, duplicateFor } from '../lib/automationStore';
import { insertReceipt, prepareReceipt } from '../lib/planning/receipts';
import { v4 as uuidv4 } from 'uuid';
import { scanReceiptImage } from '../lib/ocr/receiptScanner';
import { getCategoryIcon } from '../lib/constants';

// ─── Schemas ────────────────────────────────────────────────────────────────

const expenseSchema = z.object({
  amount: z.number().min(0.01, 'Amount must be greater than 0'),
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
  amount: z.number().min(0.01, 'Amount must be greater than 0'),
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
type FriendSplit = { id: string; name: string; amount: string; debtId?: string; txId?: string };

// ─── Component ───────────────────────────────────────────────────────────────

export default function AddExpenseModal({
  open, onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: accounts } = useAccounts();
  const { data: categories } = useCategories();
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
  const [isSplitWithOthers, setIsSplitWithOthers] = useState(false);
  const [friendSplits, setFriendSplits] = useState<FriendSplit[]>([]);

  // ── Edit query ──────────────────────────────────────────────────────────
  const { data: editingTx } = useQuery({
    queryKey: ['transaction', editingTransactionId],
    queryFn: async () => {
      if (!editingTransactionId) return null;
      return powerSync.getOptional<any>('SELECT * FROM transactions WHERE id = ?', [editingTransactionId]);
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

  const [txType, isLoan, selectedCategory, watchedAmount] = useWatch({ control, name: ['type', 'is_loan', 'category_id', 'amount'] });

  // ── Split across accounts computed values ───────────────────────────────
  const splitTotal = splitLegs.reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0);
  const splitRemainder = Math.round(((watchedAmount || 0) - splitTotal) * 100) / 100;
  const isSplitBalanced = Math.abs(splitRemainder) < 0.01;

  // ── Split with others computed values ────────────────────────────────────
  const friendSplitsTotal = friendSplits.reduce((sum, f) => sum + (parseFloat(f.amount) || 0), 0);
  const rawUserShare = (watchedAmount || 0) - friendSplitsTotal;
  const userShare = Math.round(rawUserShare * 100) / 100;

  const addFriendSplit = () =>
    setFriendSplits(prev => [...prev, { id: uuidv4(), name: '', amount: '' }]);

  const removeFriendSplit = (id: string) =>
    setFriendSplits(prev => prev.filter(f => f.id !== id));

  const updateFriendSplit = (id: string, field: 'name' | 'amount', value: string) =>
    setFriendSplits(prev => prev.map(f => f.id === id ? { ...f, [field]: value } : f));

  const handleDivideEqually = () => {
    const total = parseMinorUnits(String(watchedAmount));
    if (!total || !friendSplits.length) return;
    const shares = allocateEqual(total, friendSplits.length + 1);
    setFriendSplits(previous => previous.map((friend, index) => ({ ...friend, amount: (shares[index] / 100).toFixed(2) })));
  };

  // ── Split helpers ───────────────────────────────────────────────────────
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
      amount: advancedDraft && parseMinorUnits(advancedDraft.amount) ? Number(advancedDraft.amount) : undefined,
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
    resetSplitState();
    setIsSplitWithOthers(false);
    setFriendSplits([]);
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
          // Check if this transaction is part of a "Split with others" group
          const splitGroupId = extractSplitGroupId(editingTx.note);
          if (splitGroupId) {
            const siblings = await powerSync.getAll<any>(
              `SELECT t.*, a.name as account_name FROM transactions t
               LEFT JOIN accounts a ON t.account_id = a.id
               WHERE t.note LIKE ?
               ORDER BY t.created_at ASC`,
              [`%[split:${splitGroupId}]%`]
            );

            const friends: FriendSplit[] = [];
            let totalCents = 0;
            let userTx: any = null;

            for (const s of siblings) {
              totalCents += s.amount_cents;
              if (s.debt_id) {
                const debt = await powerSync.getOptional<any>(
                  'SELECT id, borrower_name FROM debts WHERE id = ?',
                  [s.debt_id]
                );
                friends.push({
                  id: uuidv4(),
                  name: debt?.borrower_name || '',
                  amount: (s.amount_cents / 100).toFixed(2),
                  debtId: s.debt_id,
                  txId: s.id,
                });
              } else {
                userTx = s;
              }
            }

            setIsSplitWithOthers(true);
            setFriendSplits(friends.length > 0 ? friends : [{ id: uuidv4(), name: '', amount: '' }]);
            setMode('expense');
            reset({
              amount: totalCents / 100,
              type: 'expense',
              account_id: userTx ? userTx.account_id : editingTx.account_id,
              category_id: userTx ? (userTx.category_id || '') : (editingTx.category_id || ''),
              note: formatTransactionNote(editingTx.note),
              merchant: labelledMerchant,
              occurred_at: localDate(new Date(editingTx.occurred_at)),
              is_loan: false,
              borrower_name: '',
            });
            return;
          }

          setIsSplitWithOthers(false);
          setFriendSplits([]);

          // Check if debt_id belongs to an actual debt record vs a split/transfer group UUID
          const debtRow = editingTx.debt_id
            ? await powerSync.getOptional<any>('SELECT id, borrower_name FROM debts WHERE id = ?', [editingTx.debt_id])
            : null;
          const isActualLoan = !!debtRow;

          let initialNote = editingTx.note || '';
          if (debtRow?.borrower_name) {
            const suffix = ` (${debtRow.borrower_name})`;
            if (initialNote.endsWith(suffix)) {
              initialNote = initialNote.slice(0, -suffix.length);
            }
          }

          setMode(editingTx.type as 'expense' | 'income');
          reset({
            amount: editingTx.amount_cents / 100,
            type: editingTx.type,
            account_id: editingTx.account_id,
            category_id: editingTx.category_id || '',
            note: initialNote,
            merchant: labelledMerchant,
            occurred_at: localDate(new Date(editingTx.occurred_at)),
            is_loan: isActualLoan,
            borrower_name: debtRow?.borrower_name ?? '',
          });
        }
      } else if (!editingTransactionId) {
        reset(getDefaultExpenseValues());
        tReset(getDefaultTransferValues());
      }
    })();
  }, [editingTx, open, editingTransactionId, reset, tReset, getDefaultExpenseValues, getDefaultTransferValues]);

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
        alert('Please enter a valid total amount.');
        return;
      }
      // Validate note
      if (!formValues.note) {
        alert('A note is required for the split payment.');
        return;
      }
      // Validate all legs have account + amount
      const invalidLeg = splitLegs.find(l => !l.accountId || parseMinorUnits(l.amount) === null);
      if (invalidLeg) {
        alert('Every split leg must have an account selected and a valid amount.');
        return;
      }
      // Validate amounts sum to total
      if (splitLegs.reduce((sum, leg) => sum + (parseMinorUnits(leg.amount) ?? 0), 0) !== parseMinorUnits(String(formValues.amount))) {
        alert(
          splitRemainder > 0
            ? `Amounts don't cover the total. Remaining: ${currency}${splitRemainder.toFixed(2)}`
            : `Amounts exceed the total by: ${currency}${Math.abs(splitRemainder).toFixed(2)}`
        );
        return;
      }
      // Validate no duplicate accounts
      const accountIds = splitLegs.map(l => l.accountId);
      if (new Set(accountIds).size !== accountIds.length) {
        alert('Each split leg must use a different account.');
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
      alert('Could not save the split. Check the payment accounts and amounts.');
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
    if (!data.account_id) {
      setError('account_id', { message: 'Account is required' });
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    try {
      const userId = await getExpenseOwner();
      if (!userId) throw new Error('Not authenticated');

      const amount_cents = parseMinorUnits(String(data.amount));
      const previous = readNote(editingTx?.note).fields;
      if (previous.reconcile || previous.subscription || previous.refund || previous['shared-personal'] || previous['shared-cash'] ||
          previous['shared-refund'] || previous['shared-settlement'] || previous['saving-transfer'] || (editingTransactionId && await powerSync.getOptional(
        "SELECT id FROM transactions WHERE user_id=? AND type='income' AND instr(note,?)>0 LIMIT 1", [userId, '[refund:' + editingTransactionId + ']']))) {
        throw new Error('Open the related transaction, subscription, or reconciliation history to review this posting.');
      }
      if (!amount_cents) throw new Error('Use a positive amount with at most two decimal places.');
      const posting: Posting = { id: advancedDraft?.id ?? uuidv4(), user_id: userId, type: data.type,
        amount_cents, account_id: data.account_id, category_id: data.category_id || null, debt_id: null,
        note: writeNote(data.note, draftFields()), occurred_at: dateFromInput(data.occurred_at), created_at: new Date().toISOString() };
      if (!editingTransactionId && !data.is_loan && !isSplitWithOthers) {
        if (receiptReviewed.current) {
          const duplicate = await duplicateFor(powerSync, posting);
          if (duplicate && !confirm('A similar payment exists. Confirm that this receipt is a separate payment.')) return;
          const receipt = keepReceipt && scannedReceipt ? await prepareReceipt(scannedReceipt) : null;
          await confirmImports([posting], new Set(duplicate ? [posting.id] : []), undefined,
            receipt ? tx => insertReceipt(tx, userId, posting.id, crypto.randomUUID(), receipt) : undefined);
        } else await savePosting(posting);
      } else {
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
          // ── Handle "Split with others" ──
          if (isSplitWithOthers && data.type === 'expense') {
            if (friendSplits.length === 0) {
              throw new Error('Add at least one person who owes you.');
            }
            for (const f of friendSplits) {
              if (!f.name.trim()) {
                throw new Error('Enter a name for each person who owes you.');
              }
              const amt = parseMinorUnits(f.amount);
              if (!amt || amt <= 0) {
                throw new Error('Enter a valid amount for each person.');
              }
            }

            const rawCleanNote = cleanTransactionNote(data.note).trim();
            const occurredAtIso = posting.occurred_at;
            const nowIso = new Date().toISOString();
            const existingGroupId = editingTx ? extractSplitGroupId(editingTx.note) : null;
            const splitGroupId = existingGroupId || uuidv4();
            const splitFields = { ...readNote(editingTx?.note).fields, ...draftFields(), split: [splitGroupId] };
            const myNote = writeNote(rawCleanNote, splitFields);
            const userShareCents = amount_cents - friendSplits.reduce((sum, friend) => sum + parseMinorUnits(friend.amount)!, 0);
            if (userShareCents < 0) throw new Error('The amounts owed exceed the total expense.');

            if (editingTransactionId && existingGroupId) {
              // Editing existing split group
              const existingSiblings = await tx.getAll<any>(
                `SELECT id, debt_id FROM transactions WHERE note LIKE ?`,
                [`%[split:${splitGroupId}]%`]
              );
              const existingUserTx = existingSiblings.find((s: any) => !s.debt_id);

              if (userShareCents > 0) {
                if (existingUserTx) {
                  await tx.execute(
                    `UPDATE transactions SET amount_cents=?, account_id=?, category_id=?, note=?, occurred_at=? WHERE id=?`,
                    [userShareCents, data.account_id, data.category_id || null, myNote, occurredAtIso, existingUserTx.id]
                  );
                } else {
                  await tx.execute(
                    `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, 'expense', ?, ?, ?, NULL, ?, ?)`,
                    [uuidv4(), userId, userShareCents, occurredAtIso, data.account_id, data.category_id || null, myNote, nowIso]
                  );
                }
              } else if (existingUserTx) {
                await assertPostingCanDetach(tx, userId, existingUserTx.id);
                await tx.execute('DELETE FROM transactions WHERE id=?', [existingUserTx.id]);
              }

              // Clean up any removed friends
              const keptDebtIds = new Set(friendSplits.map(f => f.debtId).filter(Boolean));
              for (const sib of existingSiblings) {
                if (sib.debt_id && !keptDebtIds.has(sib.debt_id)) {
                  if (await tx.getOptional('SELECT id FROM transactions WHERE debt_id=? AND type=\'income\' LIMIT 1', [sib.debt_id])) {
                    throw new Error('Keep friends with recorded repayments in the split.');
                  }
                  await assertPostingCanDetach(tx, userId, sib.id);
                  await keepLegacyDebt(sib.debt_id);
                  await tx.execute('DELETE FROM transactions WHERE id=?', [sib.id]);
                  await tx.execute('DELETE FROM debts WHERE id=?', [sib.debt_id]);
                }
              }

              // Update kept friends or insert new ones
              for (const f of friendSplits) {
                const fAmountCents = parseMinorUnits(f.amount)!;
                const fName = f.name.trim();
                const fNote = writeNote(`${rawCleanNote} (${fName})`, splitFields);

                if (f.debtId && f.txId) {
                  const existingDebt = await tx.getOptional<any>(
                    'SELECT original_amount_cents, balance_remaining_cents FROM debts WHERE id = ?',
                    [f.debtId]
                  );
                  const repaidCents = existingDebt ? Math.max(0, existingDebt.original_amount_cents - existingDebt.balance_remaining_cents) : 0;
                  if (fAmountCents < repaidCents) throw new Error('A friend’s share cannot be less than the amount already repaid.');
                  const newBalanceCents = fAmountCents - repaidCents;
                  await tx.execute(
                    `UPDATE debts SET borrower_name=?, original_amount_cents=?, balance_remaining_cents=? WHERE id=?`,
                    [fName, fAmountCents, newBalanceCents, f.debtId]
                  );
                  await tx.execute(
                    `UPDATE transactions SET amount_cents=?, account_id=?, note=?, occurred_at=? WHERE id=?`,
                    [fAmountCents, data.account_id, fNote, occurredAtIso, f.txId]
                  );
                } else {
                  const newDebtId = uuidv4();
                  await tx.execute(
                    `INSERT INTO debts (id, user_id, borrower_name, original_amount_cents, balance_remaining_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
                    [newDebtId, userId, fName, fAmountCents, fAmountCents, occurredAtIso]
                  );
                  await tx.execute(
                    `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, 'expense', ?, ?, NULL, ?, ?, ?)`,
                    [uuidv4(), userId, fAmountCents, occurredAtIso, data.account_id, newDebtId, fNote, nowIso]
                  );
                }
              }
            } else if (editingTransactionId && !existingGroupId) {
              // Converting existing single transaction into a split
              if (editingTx?.debt_id) {
                if (await tx.getOptional("SELECT id FROM transactions WHERE debt_id=? AND type='income' LIMIT 1", [editingTx.debt_id])) throw new Error('Keep the original loan when it has repayments.');
                await keepLegacyDebt(editingTx.debt_id);
                await tx.execute('UPDATE transactions SET debt_id = NULL WHERE id = ?', [editingTransactionId]);
                await tx.execute('DELETE FROM debts WHERE id = ?', [editingTx.debt_id]);
              }

              if (userShareCents > 0) {
                await tx.execute(
                  `UPDATE transactions SET amount_cents=?, account_id=?, category_id=?, debt_id=NULL, note=?, occurred_at=? WHERE id=?`,
                  [userShareCents, data.account_id, data.category_id || null, myNote, occurredAtIso, editingTransactionId]
                );
              } else {
                await assertPostingCanDetach(tx, userId, editingTransactionId);
                await tx.execute('DELETE FROM transactions WHERE id=?', [editingTransactionId]);
              }

              for (const f of friendSplits) {
                const fAmountCents = parseMinorUnits(f.amount)!;
                const fName = f.name.trim();
                const fDebtId = uuidv4();
                await tx.execute(
                  `INSERT INTO debts (id, user_id, borrower_name, original_amount_cents, balance_remaining_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
                  [fDebtId, userId, fName, fAmountCents, fAmountCents, occurredAtIso]
                );
                await tx.execute(
                  `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, 'expense', ?, ?, NULL, ?, ?, ?)`,
                  [uuidv4(), userId, fAmountCents, occurredAtIso, data.account_id, fDebtId, writeNote(`${rawCleanNote} (${fName})`, splitFields), nowIso]
                );
              }
            } else {
              // Creating a brand new split
              if (userShareCents > 0) {
                await tx.execute(
                  `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, 'expense', ?, ?, ?, NULL, ?, ?)`,
                  [uuidv4(), userId, userShareCents, occurredAtIso, data.account_id, data.category_id || null, myNote, nowIso]
                );
              }

              for (const f of friendSplits) {
                const fAmountCents = parseMinorUnits(f.amount)!;
                const fName = f.name.trim();
                const fDebtId = uuidv4();
                await tx.execute(
                  `INSERT INTO debts (id, user_id, borrower_name, original_amount_cents, balance_remaining_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
                  [fDebtId, userId, fName, fAmountCents, fAmountCents, occurredAtIso]
                );
                await tx.execute(
                  `INSERT INTO transactions (id, user_id, amount_cents, type, occurred_at, account_id, category_id, debt_id, note, created_at) VALUES (?, ?, ?, 'expense', ?, ?, NULL, ?, ?, ?)`,
                  [uuidv4(), userId, fAmountCents, occurredAtIso, data.account_id, fDebtId, writeNote(`${rawCleanNote} (${fName})`, splitFields), nowIso]
                );
              }
            }

            return;
          }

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
                [debt_id, userId, data.borrower_name, amount_cents, amount_cents, new Date().toISOString()],
              );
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
      alert(error instanceof Error && error.constructor === Error ? error.message : 'Could not save transaction.');
    } finally {
      submitting.current = false;
    }
  };

  // ── Submit transfer ─────────────────────────────────────────────────────
  const onTransferSubmit = async (data: any) => {
    if (readNote(editingTx?.note).fields['saving-transfer']) { alert('Correct this transfer from its savings timeline.'); return; }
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
      alert('Could not save the transfer. Check both accounts and the amount.');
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
      if (containsVerification(result.rawText)) { alert('Verification messages cannot be imported.'); return; }
      receiptReviewed.current = true;
      setScannedReceipt(file);
      if (result.amount !== null) setValue('amount', result.amount, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
      if (result.occurred_at) setValue('occurred_at', result.occurred_at);
      if (result.note) { setValue('note', result.note); setValue('merchant', result.note.slice(0, 160)); }
      const mapped = getOwnerPreferences().merchantRules?.[normalizeMerchant(result.note ?? '')];
      const category = categories?.find(item => item.id === (mapped ?? result.category_id));
      if (category && !getValues('category_id')) setValue('category_id', category.id);
    } catch {
      alert('The receipt could not be read. Enter its details manually.');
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
      alert('This record could not move to Trash. Loan or settlement records with linked balances remain in the ledger.');
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <Dialog.Root open={open} onOpenChange={v => {
      if (!v) {
        resetToNew();
      }
      onOpenChange(v);
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet p-6 pb-10 max-h-[92vh] overflow-y-auto data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Log expenses, income, transfers, and shared payments.</Dialog.Description>

          {/* Header */}
          <div className="flex items-center justify-between mb-6">
            <Dialog.Title className="text-lg font-bold tracking-tight text-p-text">
              {editingTransactionId ? 'Edit Transaction' : 'New Transaction'}
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className="icon-btn-hit w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center hover:bg-white/10 transition-colors">
              <X size={16} aria-hidden="true" className="text-p-text-sub" />
            </Dialog.Close>
          </div>

          {/* Mode tabs — only shown when creating new */}
          {!editingTransactionId && (
            <div className="flex gap-2 p-1 bg-p-bg rounded-2xl border border-p-outline mb-5">
              {(['expense', 'income', 'transfer'] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => { setMode(m); if (isSplit) resetSplitState(); }}
                  className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 rounded-xl cursor-pointer text-sm font-semibold transition-all ${
                    mode === m
                      ? m === 'expense' ? 'bg-p-rose-dim text-p-rose'
                        : m === 'income' ? 'bg-p-mint-dim text-p-mint'
                        : 'bg-p-primary-dim text-p-primary'
                      : 'text-p-text-sub hover:text-p-text'
                  }`}
                >
                  {m === 'expense' && <ArrowDownRight size={15} />}
                  {m === 'income' && <ArrowUpRight size={15} />}
                  {m === 'transfer' && <ArrowLeftRight size={15} />}
                  {m.charAt(0).toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
          )}

          {/* ── TRANSFER FORM ── */}
          {mode === 'transfer' ? (
            <form onSubmit={event => void tHandleSubmit(onTransferSubmit)(event)} className="flex flex-col gap-5">

              {/* Amount */}
              <div className="relative">
                <label htmlFor="transfer-amount" className="sr-only">Amount</label>
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-light text-p-text-dim" aria-hidden="true">{currency}</span>
                <input
                  id="transfer-amount"
                  type="number" inputMode="decimal" step="0.01" placeholder="0.00"
                  aria-invalid={!!tErrors.amount}
                  aria-describedby={tErrors.amount ? 'transfer-amount-error' : undefined}
                  className="w-full bg-p-bg border border-p-outline rounded-2xl py-4 pl-10 pr-4 text-3xl font-bold text-p-text placeholder-p-text-dim outline-none focus:border-p-primary-border focus:shadow-[0_0_0_3px_rgba(196,181,253,0.08)] transition-all disabled:opacity-60"
                  {...tReg('amount', { valueAsNumber: true })}
                />
                {tErrors.amount && <span id="transfer-amount-error" className="text-xs text-p-rose mt-1 block">{tErrors.amount.message?.toString()}</span>}
              </div>

              {/* From account */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="transfer-from-account" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">From Account</label>
                <select
                  id="transfer-from-account"
                  className="p-input appearance-none"
                  aria-invalid={!!tErrors.from_account_id}
                  aria-describedby={tErrors.from_account_id ? 'transfer-from-error' : undefined}
                  {...tReg('from_account_id')}
                >
                  <option value="">Select Account</option>
                  {accounts?.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {tErrors.from_account_id && <span id="transfer-from-error" className="text-xs text-p-rose">{tErrors.from_account_id.message?.toString()}</span>}
              </div>

              {/* Arrow divider */}
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-p-outline" />
                <div className="w-8 h-8 rounded-full bg-p-primary-dim border border-p-primary-border flex items-center justify-center">
                  <ArrowLeftRight size={14} className="text-p-primary" />
                </div>
                <div className="flex-1 h-px bg-p-outline" />
              </div>

              {/* To account */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="transfer-to-account" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">To Account</label>
                <select
                  id="transfer-to-account"
                  className="p-input appearance-none"
                  aria-invalid={!!tErrors.to_account_id}
                  aria-describedby={tErrors.to_account_id ? 'transfer-to-error' : undefined}
                  {...tReg('to_account_id')}
                >
                  <option value="">Select Account</option>
                  {accounts?.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {tErrors.to_account_id && <span id="transfer-to-error" className="text-xs text-p-rose">{tErrors.to_account_id.message?.toString()}</span>}
              </div>

              {/* Note */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="transfer-note" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Note (optional)</label>
                <input id="transfer-note" type="text" placeholder="e.g. Moving savings…" className="p-input" {...tReg('note')} />
              </div>

              {/* Date */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="transfer-date" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Date</label>
                <input id="transfer-date" type="date" className="p-input" {...tReg('occurred_at')} />
              </div>

              {(
                <button type="submit" disabled={tIsSubmitting} className="p-btn-primary">
                  {tIsSubmitting ? 'Transferring…' : 'Transfer'}
                </button>
              )}

              {editingTransactionId && (
                <button type="button" onClick={handleDelete} className="mt-2 py-3 w-full text-center text-sm font-semibold text-p-rose bg-p-rose-dim/30 rounded-2xl hover:bg-p-rose-dim transition-colors">
                  Delete Transfer
                </button>
              )}
            </form>

          ) : isEditingSplit ? (
          /* ── EDITING SPLIT — READ-ONLY VIEW ── */
            <div className="flex flex-col gap-5">

              {/* Total (read-only sum of all legs) */}
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-light text-p-text-dim">{currency}</span>
                <input
                  type="number"
                  readOnly
                  value={((splitSiblings?.reduce((s: number, l: any) => s + l.amount_cents, 0) ?? 0) / 100).toFixed(2)}
                  className="w-full bg-p-bg border border-p-outline rounded-2xl py-4 pl-10 pr-4 text-3xl font-bold text-p-text opacity-60 outline-none"
                />
              </div>

              {/* Split legs (read-only) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Split Accounts</label>
                <div className="rounded-2xl border border-p-outline overflow-hidden">
                  {splitSiblings?.map((leg: any, idx: number) => (
                    <div
                      key={leg.id}
                      className={`flex items-center justify-between px-4 py-3 ${idx < (splitSiblings.length - 1) ? 'border-b border-p-outline' : ''}`}
                    >
                      <span className="text-sm font-medium text-p-text">{leg.account_name}</span>
                      <span className="mono-num text-sm text-p-text-sub">
                        {currency}{(leg.amount_cents / 100).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Note (read-only) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Note</label>
                <input type="text" readOnly value={editingTx?.note || ''} className="p-input opacity-60" />
              </div>

              {/* Date (read-only) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Date</label>
                <input type="date" readOnly value={editingTx?.occurred_at?.split('T')[0] || ''} className="p-input opacity-60" />
              </div>

              {/* Delete all legs */}
              <button
                type="button"
                onClick={handleDelete}
                className="mt-2 py-3 w-full text-center text-sm font-semibold text-p-rose bg-p-rose-dim/30 rounded-2xl hover:bg-p-rose-dim transition-colors"
              >
                Delete Split Payment
              </button>
            </div>

          ) : (
          /* ── EXPENSE / INCOME FORM ── */
            <form onSubmit={event => void handleSubmit(onSubmit)(event)} className="flex flex-col gap-5">

              {/* Type toggle shown only when editing */}
              {editingTransactionId && (
                <div className="flex gap-2 p-1 bg-p-bg rounded-2xl border border-p-outline">
                  {(['expense', 'income'] as const).map(t => (
                    <label key={t} className={`flex flex-1 items-center justify-center gap-2 py-2.5 rounded-xl cursor-pointer text-sm font-semibold transition-all ${
                      txType === t
                        ? t === 'expense' ? 'bg-p-rose-dim text-p-rose' : 'bg-p-mint-dim text-p-mint'
                        : 'text-p-text-sub hover:text-p-text'
                    }`}>
                      <input type="radio" value={t} className="sr-only" {...register('type')} />
                      {t === 'expense' ? <ArrowDownRight size={16} /> : <ArrowUpRight size={16} />}
                      {t.charAt(0).toUpperCase() + t.slice(1)}
                    </label>
                  ))}
                </div>
              )}

              {/* Amount */}
              <div className="relative">
                <label htmlFor="tx-amount" className="sr-only">Amount</label>
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-light text-p-text-dim" aria-hidden="true">{currency}</span>
                <input
                  id="tx-amount"
                  type="number" inputMode="decimal" step="0.01" placeholder="0.00"
                  aria-invalid={!!errors.amount}
                  aria-describedby={errors.amount ? 'tx-amount-error' : undefined}
                  className="w-full bg-p-bg border border-p-outline rounded-2xl py-4 pl-10 pr-4 text-3xl font-bold text-p-text placeholder-p-text-dim outline-none focus:border-p-primary-border focus:shadow-[0_0_0_3px_rgba(196,181,253,0.08)] transition-all"
                  {...register('amount', { valueAsNumber: true })}
                />
                {errors.amount && <span id="tx-amount-error" className="text-xs text-p-rose mt-1 block">{errors.amount.message?.toString()}</span>}
              </div>

              {/* ── ACCOUNT SECTION ── */}
              {isSplit ? (
                /* Split legs UI */
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Split Across Accounts</label>
                    <span className={`text-xs font-semibold mono-num transition-colors ${isSplitBalanced ? 'text-p-mint' : 'text-p-rose'}`}>
                      {isSplitBalanced
                        ? '✓ Balanced'
                        : splitRemainder > 0
                          ? `Remaining: ${currency}${splitRemainder.toFixed(2)}`
                          : `Over by: ${currency}${Math.abs(splitRemainder).toFixed(2)}`}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {splitLegs.map((leg, idx) => (
                      <div key={leg.id} className="flex items-center gap-2">
                        <select
                          value={leg.accountId}
                          onChange={e => updateSplitLeg(leg.id, 'accountId', e.target.value)}
                          className="p-input flex-1 appearance-none min-w-0"
                        >
                          <option value="">Account {idx + 1}</option>
                          {accounts?.map((a: any) => (
                            <option key={a.id} value={a.id}>{a.name}</option>
                          ))}
                        </select>
                        <div className="flex items-center rounded-2xl bg-p-bg border border-p-outline px-3.5 py-3.5 focus-within:border-p-primary-border focus-within:shadow-[0_0_0_3px_rgba(196,181,253,0.08)] transition-all w-28 flex-shrink-0">
                          <span className="text-sm font-medium text-p-text-dim mr-1.5 select-none shrink-0">{currency}</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            placeholder="0.00"
                            aria-label={`Amount for account ${idx + 1}`}
                            value={leg.amount}
                            onChange={e => updateSplitLeg(leg.id, 'amount', e.target.value)}
                            className="w-full bg-transparent text-sm text-p-text placeholder-p-text-dim outline-none mono-num p-0 border-none min-w-0"
                          />
                        </div>
                        {/* Only show remove button when there are more than 2 legs */}
                        {splitLegs.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeSplitLeg(leg.id)}
                            className="w-9 h-9 rounded-full bg-p-rose-dim border border-p-rose/20 flex items-center justify-center text-p-rose hover:brightness-110 transition-all flex-shrink-0"
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  {/* Add account button */}
                  <button
                    type="button"
                    onClick={addSplitLeg}
                    className="flex items-center justify-center gap-2 w-full py-2.5 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all"
                  >
                    <Plus size={14} /> Add Account
                  </button>
                </div>
              ) : (
                /* Single account picker */
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="tx-account" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Account</label>
                  <select
                    id="tx-account"
                    className="p-input appearance-none"
                    aria-invalid={!!errors.account_id}
                    aria-describedby={errors.account_id ? 'tx-account-error' : undefined}
                    {...register('account_id')}
                  >
                    <option value="">Select Account</option>
                    {accounts?.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  {errors.account_id && <span id="tx-account-error" className="text-xs text-p-rose">{errors.account_id.message?.toString()}</span>}
                </div>
              )}

              {/* Split toggle — only available when creating a new expense */}
              {!editingTransactionId && mode === 'expense' && (
                <div
                  onClick={toggleSplit}
                  className="flex items-center gap-3 cursor-pointer"
                >
                  <div className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all flex-shrink-0 ${isSplit ? 'bg-p-primary border-p-primary' : 'border-p-outline bg-p-bg'}`}>
                    {isSplit && <span className="text-[#1e1040] text-xs font-bold">✓</span>}
                  </div>
                  <span className="text-sm text-p-text-sub">Split across multiple accounts</span>
                </div>
              )}

              {/* Note */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="tx-note" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Note</label>
                <input
                  id="tx-note"
                  type="text"
                  placeholder="Description…"
                  className="p-input"
                  aria-invalid={!!errors.note}
                  aria-describedby={errors.note ? 'tx-note-error' : undefined}
                  {...register('note')}
                />
                {errors.note && <span id="tx-note-error" className="text-xs text-p-rose">{errors.note.message?.toString()}</span>}
              </div>

              {/* Categories */}
              {mode === 'expense' && <label className="text-sm text-p-text-sub" htmlFor="tx-merchant">Merchant (optional)
                <input id="tx-merchant" type="text" maxLength={160} className="p-input mt-1" {...register('merchant')} />
              </label>}
              {categories && categories.length > 0 && (
                <div className="flex flex-col gap-2">
                  <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Category</label>
                  <div className="grid grid-cols-5 gap-2">
                    <label className={`flex flex-col items-center gap-1.5 p-2 rounded-2xl cursor-pointer transition-all ${!selectedCategory ? 'bg-p-primary-dim ring-1 ring-p-primary-border' : 'bg-p-bg hover:bg-p-surface-high'}`}>
                      <input type="radio" value="" className="sr-only" {...register('category_id')} defaultChecked />
                      <span className="text-lg">🚫</span>
                      <span className="text-[9px] text-p-text-sub leading-tight text-center">None</span>
                    </label>
                    {categories.map((c: any) => {
                      const isSelected = selectedCategory === c.id;
                      const IconEl = getCategoryIcon(c.icon);
                      return (
                        <label key={c.id} className={`flex flex-col items-center gap-1.5 p-2 rounded-2xl cursor-pointer transition-all ${isSelected ? 'bg-p-primary-dim ring-1 ring-p-primary-border' : 'bg-p-bg hover:bg-p-surface-high'}`}>
                          <input type="radio" value={c.id} className="sr-only" {...register('category_id')} />
                          <div className={`w-8 h-8 rounded-full flex items-center justify-center ${isSelected ? 'text-p-primary' : 'text-p-text-sub'}`}>
                            {IconEl ? <IconEl size={18} /> : <span className="text-base">📦</span>}
                          </div>
                          <span className="text-[9px] text-p-text-sub leading-tight text-center line-clamp-1">{c.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Date */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="tx-date" className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Date</label>
                <input id="tx-date" type="date" className="p-input" {...register('occurred_at')} />
              </div>

              {/* ── SPLIT WITH OTHERS ── */}
              {!isSplit && (
                <div className="flex flex-col gap-3 rounded-2xl bg-p-surface border border-p-outline p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-p-primary-dim border border-p-primary-border flex items-center justify-center text-p-primary">
                        <Users size={16} />
                      </div>
                      <div>
                        <span className="text-sm font-semibold text-p-text block leading-tight">Split with others</span>
                        <span className="text-xs text-p-text-dim">I paid for others & they will pay me back</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (!isSplitWithOthers) {
                          setIsSplitWithOthers(true);
                          setValue('is_loan', false);
                          if (friendSplits.length === 0) {
                            setFriendSplits([{ id: uuidv4(), name: '', amount: '' }]);
                          }
                        } else {
                          setIsSplitWithOthers(false);
                        }
                      }}
                      className={`w-11 h-6 rounded-full transition-colors relative cursor-pointer ${
                        isSplitWithOthers ? 'bg-p-primary' : 'bg-white/10'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                          isSplitWithOthers ? 'translate-x-6 !bg-[#1e1040]' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {isSplitWithOthers && (
                    <div className="flex flex-col gap-3 pt-3 border-t border-p-outline">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">
                          People who owe you
                        </span>
                        {(watchedAmount || 0) > 0 && friendSplits.length > 0 && (
                          <button
                            type="button"
                            onClick={handleDivideEqually}
                            className="flex items-center gap-1 text-xs text-p-primary font-semibold hover:brightness-110 transition-all cursor-pointer"
                          >
                            <Calculator size={13} />
                            Split equally ({friendSplits.length + 1} ways)
                          </button>
                        )}
                      </div>

                      {/* Friends list */}
                      <div className="flex flex-col gap-2">
                        {friendSplits.map((friend, idx) => (
                          <div key={friend.id} className="flex items-center gap-2">
                            <input
                              type="text"
                              placeholder={`Person ${idx + 1} name…`}
                              value={friend.name}
                              onChange={e => updateFriendSplit(friend.id, 'name', e.target.value)}
                              className="p-input flex-1 text-sm py-2.5"
                            />
                            <div className="flex items-center rounded-2xl bg-p-bg border border-p-outline px-3.5 py-2.5 focus-within:border-p-primary-border focus-within:shadow-[0_0_0_3px_rgba(196,181,253,0.08)] transition-all w-32 flex-shrink-0">
                              <span className="text-sm font-medium text-p-text-dim mr-1.5 select-none shrink-0">
                                {currency}
                              </span>
                              <input
                                type="number"
                                step="0.01"
                                placeholder="0.00"
                                value={friend.amount}
                                onChange={e => updateFriendSplit(friend.id, 'amount', e.target.value)}
                                className="w-full bg-transparent text-sm text-p-text placeholder-p-text-dim outline-none mono-num p-0 border-none min-w-0"
                              />
                            </div>
                            {friendSplits.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeFriendSplit(friend.id)}
                                className="w-9 h-9 rounded-full bg-p-rose-dim border border-p-rose/20 flex items-center justify-center text-p-rose hover:brightness-110 transition-all flex-shrink-0"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Add person */}
                      <button
                        type="button"
                        onClick={addFriendSplit}
                        className="flex items-center justify-center gap-1.5 w-full py-2 rounded-xl border border-dashed border-p-outline text-xs font-medium text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all cursor-pointer"
                      >
                        <Plus size={13} /> Add another person
                      </button>

                      {/* Summary card */}
                      <div className="rounded-xl bg-p-bg p-3 border border-p-outline flex flex-col gap-2 text-xs">
                        <div className="flex justify-between items-center text-p-text-sub">
                          <span>Total bill:</span>
                          <span className="mono-num font-semibold text-p-text">
                            {formatCurrency(Math.round((watchedAmount || 0) * 100), currency)}
                          </span>
                        </div>
                        <div className="flex justify-between items-center text-p-text-sub">
                          <span>Others owe ({friendSplits.length}):</span>
                          <span className="mono-num font-semibold text-amber-400">
                            {formatCurrency(Math.round(friendSplitsTotal * 100), currency)}
                          </span>
                        </div>
                        <div className="flex justify-between items-center pt-2 border-t border-p-outline font-bold">
                          <span className="text-p-text">Your personal share:</span>
                          <span className={`mono-num text-sm ${userShare < 0 ? 'text-p-rose' : 'text-p-primary'}`}>
                            {formatCurrency(Math.round(userShare * 100), currency)}
                          </span>
                        </div>

                        {userShare < 0 ? (
                          <p className="text-p-rose font-medium text-[11px] mt-1">
                            ⚠️ Sum of portions exceeds the total by {formatCurrency(Math.abs(Math.round(userShare * 100)), currency)}
                          </p>
                        ) : userShare === 0 ? (
                          <p className="text-p-text-dim text-[11px] mt-0.5">
                            Entire bill is covered by others (100% lent).
                          </p>
                        ) : (
                          <p className="text-p-mint text-[11px] mt-0.5">
                            ✓ Only {formatCurrency(Math.round(userShare * 100), currency)} will count against your budget.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Loan toggle — hidden when splitting */}
              {!isSplit && !isSplitWithOthers && (
                <div 
                  onClick={() => setValue('is_loan', !isLoan)}
                  className="flex items-center gap-3 cursor-pointer"
                >
                  <div className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all ${isLoan ? 'bg-p-primary border-p-primary' : 'border-p-outline bg-p-bg'}`}>
                    {isLoan && <span className="text-[#1e1040] text-xs font-bold">✓</span>}
                  </div>
                  <span className="text-sm text-p-text-sub">This is a loan / I'll be paid back</span>
                </div>
              )}

              {isLoan && !isSplit && !isSplitWithOthers && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">Borrower Name</label>
                  <input type="text" placeholder="Who did you lend to?" className="p-input" {...register('borrower_name')} />
                  {errors.borrower_name && <span className="text-xs text-p-rose">{errors.borrower_name.message?.toString()}</span>}
                </div>
              )}

              {scannedReceipt && !editingTransactionId && !isLoan && !isSplit && !isSplitWithOthers && <label className="block text-sm">
                <input type="checkbox" checked={keepReceipt} onChange={e => setKeepReceipt(e.target.checked)} /> Keep scanned receipt on this device
              </label>}
              {/* Actions */}
              <div className="flex gap-3 mt-2">
                {/* OCR button — hidden when in split mode since the camera icon would clutter the layout */}
                {!isSplit && (
                  <>
                    <button
                      type="button"
                      aria-label="Scan receipt"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={ocrLoading}
                      className="flex items-center justify-center gap-2 rounded-full border border-p-outline bg-p-surface px-5 py-4 text-p-text-sub hover:text-p-text hover:border-p-outline-focus transition-all"
                    >
                      {ocrLoading ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
                    </button>
                    <input type="file" accept="image/*" capture="environment" ref={fileInputRef} onChange={handleScanReceipt} className="hidden" />
                  </>
                )}
                {isSplit ? (
                  <button
                    type="button"
                    onClick={onSplitSubmit}
                    disabled={splitSubmitting}
                    className="p-btn-primary flex-1"
                  >
                    {splitSubmitting ? 'Saving…' : 'Save Split Payment'}
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={isSubmitting || (isSplitWithOthers && userShare < 0)}
                    className="p-btn-primary flex-1"
                  >
                    {isSubmitting
                      ? 'Saving…'
                      : editingTransactionId
                        ? 'Save Changes'
                        : isSplitWithOthers
                          ? 'Save Split Expense'
                          : 'Save Transaction'}
                  </button>
                )}
              </div>

              {editingTransactionId && (
                <button type="button" onClick={handleDelete} className="mt-2 py-3 w-full text-center text-sm font-semibold text-p-rose bg-p-rose-dim/30 rounded-2xl hover:bg-p-rose-dim transition-colors">
                  Delete Transaction
                </button>
              )}
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
