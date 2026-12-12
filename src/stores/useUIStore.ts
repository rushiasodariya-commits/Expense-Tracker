import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { uiSettingsKey } from '../lib/owner';
import type { ExpenseDraft } from '../lib/ownerPreferences';
type AdvancedDraft = Partial<ExpenseDraft> & Pick<ExpenseDraft, 'id'> & { type?: 'expense' | 'income' | 'transfer'; toAccount?: string; openSplit?: boolean };

interface UIState {
  quickRequest: Partial<ExpenseDraft> | null;
  openQuickEntry: (draft?: Partial<ExpenseDraft>) => void;
  closeQuickEntry: () => void;
  advancedDraft: AdvancedDraft | null;
  openAdvanced: (draft: AdvancedDraft) => void;
  notice: { text: string; undoBatch?: string; undoKind?: 'expense' } | null;
  setNotice: (notice: UIState['notice']) => void;
  isExpenseModalOpen: boolean;
  setExpenseModalOpen: (open: boolean) => void;
  editingTransactionId: string | null;
  setEditingTransactionId: (id: string | null) => void;
  hasSeenTutorial: boolean;
  setHasSeenTutorial: (seen: boolean) => void;
  currency: string;
  setCurrency: (currency: string) => void;
  accentColor: string;
  setAccentColor: (color: string) => void;
  defaultAccountId: string | null;
  setDefaultAccountId: (id: string | null) => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      quickRequest: null,
      openQuickEntry: (quickRequest = {}) => set({ quickRequest }),
      closeQuickEntry: () => set({ quickRequest: null }),
      advancedDraft: null,
      openAdvanced: (advancedDraft) => set({ advancedDraft, quickRequest: null, isExpenseModalOpen: true, editingTransactionId: null }),
      notice: null,
      setNotice: notice => set({ notice }),
      isExpenseModalOpen: false,
      setExpenseModalOpen: (open) => set((state) => ({
        isExpenseModalOpen: open,
        editingTransactionId: open ? state.editingTransactionId : null,
        advancedDraft: open ? state.advancedDraft : null,
      })),
      editingTransactionId: null,
      setEditingTransactionId: (id) => set({ editingTransactionId: id }),
      hasSeenTutorial: false,
      setHasSeenTutorial: (seen) => set({ hasSeenTutorial: seen }),
      currency: '₹',
      setCurrency: (currency) => set({ currency }),
      accentColor: '',
      setAccentColor: (accentColor) => set({ accentColor }),
      defaultAccountId: null,
      setDefaultAccountId: (id) => set({ defaultAccountId: id }),
    }),
    {
      name: uiSettingsKey(),
      partialize: (state) => ({
        currency: state.currency,
        accentColor: state.accentColor,
        hasSeenTutorial: state.hasSeenTutorial,
        defaultAccountId: state.defaultAccountId,
      }),
    }
  )
);
