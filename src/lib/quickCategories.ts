import type { Database } from './powersync/schema';

export const suggestedCategoryNames = ['Food', 'Travel', 'Snacks', 'Shopping', 'College', 'Grocery', 'Fun', 'Other'];

export function rankCategories(categories: Database['categories'][], pinned: string[], recent: string[]) {
  const named = suggestedCategoryNames.map(name => categories.find(category => category.name?.toLowerCase() === name.toLowerCase())?.id);
  const order = new Set([...pinned, ...named.slice(0, 4), ...recent, ...named.slice(4), ...categories.map(category => category.id)]);
  return [...order].flatMap(id => categories.filter(category => category.id === id));
}
