import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { getOwnerPreferences } from './ownerPreferences';
import { readNote } from './ledger';

export const chartColors = [
  '#c4b5fd', '#fda4af', '#6ee7b7', '#bae6fd', '#fcd34d',
  '#f9a8d4', '#a5f3fc', '#86efac', '#fdba74', '#e9d5ff',
];

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Extract split group ID from a transaction note if present
export function extractSplitGroupId(note?: string | null): string | null {
  if (!note) return null;
  const match = note.match(/\[split:([a-zA-Z0-9_-]+)\]/);
  return match ? match[1] : null;
}

// Clean transaction note by stripping split metadata tags
export function cleanTransactionNote(note?: string | null): string {
  if (!note) return '';
  return readNote(note).text;
}

// Format note for display, optionally stripping the (Borrower Name) suffix
export function formatTransactionNote(note?: string | null, borrowerName?: string | null): string {
  let cleaned = cleanTransactionNote(note);
  if (borrowerName) {
    const suffix = `(${borrowerName})`;
    if (cleaned.endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).trim();
    }
  }
  return cleaned;
}

// Convert cents to standard display format with a given symbol
export function formatCurrency(cents: number, symbol: string = '$', compact = false): string {
  if (getOwnerPreferences().masked) return '••••';
  const formatted = new Intl.NumberFormat(symbol === '₹' || symbol === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: compact && cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(cents) / 100);
  const sign = cents < 0 ? '-' : '';
  return `${sign}${symbol}${formatted}`;
}

export function guessIconFromName(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('food') || n.includes('dining') || n.includes('restaurant') || n.includes('eat')) return 'Utensils';
  if (n.includes('grocer') || n.includes('market') || n.includes('supermarket')) return 'ShoppingCart';
  if (n.includes('shop') || n.includes('store') || n.includes('buy')) return 'ShoppingBag';
  if (n.includes('car') || n.includes('auto') || n.includes('vehicle')) return 'Car';
  if (n.includes('gas') || n.includes('fuel') || n.includes('petrol')) return 'Fuel';
  if (n.includes('transit') || n.includes('transport') || n.includes('train') || n.includes('bus') || n.includes('metro')) return 'Train';
  if (n.includes('health') || n.includes('medic') || n.includes('doctor') || n.includes('pharmacy')) return 'Stethoscope';
  if (n.includes('entertain') || n.includes('movie') || n.includes('film') || n.includes('cinema')) return 'Film';
  if (n.includes('game') || n.includes('play')) return 'Gamepad2';
  if (n.includes('music') || n.includes('concert') || n.includes('spotify')) return 'Music';
  if (n.includes('gift') || n.includes('present') || n.includes('donation')) return 'Gift';
  if (n.includes('edu') || n.includes('school') || n.includes('college') || n.includes('university') || n.includes('tuition')) return 'GraduationCap';
  if (n.includes('book') || n.includes('library')) return 'BookOpen';
  if (n.includes('home') || n.includes('rent') || n.includes('mortgage') || n.includes('house')) return 'Home';
  if (n.includes('utilit') || n.includes('electric') || n.includes('power') || n.includes('water')) return 'Zap';
  if (n.includes('internet') || n.includes('wifi') || n.includes('broadband')) return 'Wifi';
  if (n.includes('phone') || n.includes('mobile') || n.includes('cell')) return 'Smartphone';
  if (n.includes('salary') || n.includes('job') || n.includes('work') || n.includes('wage')) return 'Briefcase';
  if (n.includes('income') || n.includes('profit') || n.includes('earning')) return 'PiggyBank';
  if (n.includes('coffee') || n.includes('cafe')) return 'Coffee';
  if (n.includes('travel') || n.includes('flight') || n.includes('plane') || n.includes('holiday')) return 'Plane';
  if (n.includes('gym') || n.includes('fit') || n.includes('workout')) return 'Dumbbell';
  if (n.includes('laundry') || n.includes('clean') || n.includes('wash')) return 'Sparkles';
  return 'Tag'; // Default
}
