import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { browserWorkspaceOwner, isDemo, isMultiuser, isRehearsal, useLegacyWorkspace } from './owner';

export interface ExpenseDraft {
  id: string;
  amount: string;
  categoryId: string;
  accountId: string;
  note: string;
  method: string;
}

export interface Favorite extends Omit<ExpenseDraft, 'id'> {
  id: string;
  label: string;
}

export const dashboardWidgets = ['Account breakdown', 'Secondary budgets', 'Monthly insights', 'Upcoming subscriptions', 'Savings goals'] as const;
const optionalWidgets = dashboardWidgets.slice(2);

export function homeWidgets(preferences: Pick<OwnerPreferences, 'widgets' | 'hiddenWidgets'>) {
  return {
    order: [...new Set([...preferences.widgets, ...dashboardWidgets])].filter(name => dashboardWidgets.some(widget => widget === name)),
    hidden: [...new Set([...preferences.hiddenWidgets, ...optionalWidgets.filter(name => !preferences.widgets.includes(name))])],
  };
}

export interface OwnerPreferences {
  theme: 'dark' | 'light' | 'system';
  masked: boolean;
  haptics: boolean;
  lastAccount: string;
  pinnedCategories: string[];
  favorites: Favorite[];
  draft?: ExpenseDraft;
  retentionDays: number;
  widgets: string[];
  hiddenWidgets: string[];
  categoryColors?: Record<string, string>;
  lock?: { salt: string; hash: string };
  merchantRules?: Record<string, string>;
  bankAccounts?: Record<string, string>;
}

export const preferenceDefaults: OwnerPreferences = {
  theme: 'dark', masked: false, haptics: false, lastAccount: '', pinnedCategories: [],
  favorites: [], retentionDays: 30, widgets: [...dashboardWidgets], hiddenWidgets: [...optionalWidgets],
};

interface PreferenceStore {
  owner: string;
  entries: Record<string, OwnerPreferences>;
  setOwner: (owner: string) => void;
  update: (changes: Partial<OwnerPreferences>) => void;
}

export const useOwnerStore = create<PreferenceStore>()(persist(set => ({
  owner: '',
  entries: {},
  setOwner: owner => set({ owner }),
  update: changes => set(state => state.owner ? ({
    entries: { ...state.entries, [state.owner]: { ...preferenceDefaults, ...state.entries[state.owner], ...changes, masked: false } },
  }) : state),
}), {
  name: useLegacyWorkspace || isRehearsal ? 'expense-rehearsal-preferences' :
    isMultiuser ? `expense-multiuser-preferences-${browserWorkspaceOwner ?? 'guest'}` :
    isDemo ? 'expense-demo-preferences' : 'expense-owner-preferences',
  partialize: state => ({ entries: state.entries }),
  merge: (persisted, current) => {
    const entries = (persisted as Partial<PreferenceStore> | undefined)?.entries ?? {};
    return {
      ...current,
      // Version 1 and 2 backups still carry the former display setting.
      entries: Object.fromEntries(Object.entries(entries).map(([owner, preferences]) =>
        [owner, { ...preferences, masked: false }])),
    };
  },
}));

export function useOwnerPreferences() {
  return useOwnerStore(state => state.entries[state.owner] ?? preferenceDefaults);
}

export function getOwnerPreferences() {
  const { owner, entries } = useOwnerStore.getState();
  return entries[owner] ?? preferenceDefaults;
}
