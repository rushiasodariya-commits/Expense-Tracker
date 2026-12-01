import type { ConfirmedCategory, StatementRule } from './suggestions';

export interface StatementMemory {
  rules: StatementRule[];
  history: ConfirmedCategory[];
}

function memoryKey(ownerId: string) {
  return `expense-statement-memory-v1-${ownerId}`;
}

export function readStatementMemory(ownerId: string): StatementMemory {
  if (!ownerId) return { rules: [], history: [] };
  try {
    const value = JSON.parse(localStorage.getItem(memoryKey(ownerId)) ?? '{}') as Partial<StatementMemory>;
    return {
      rules: Array.isArray(value.rules) ? value.rules.filter(rule => rule?.ownerId === ownerId && typeof rule.merchantKey === 'string').slice(0, 300) : [],
      history: Array.isArray(value.history) ? value.history.filter(item => item?.ownerId === ownerId && typeof item.merchantKey === 'string').slice(0, 500) : [],
    };
  } catch { return { rules: [], history: [] }; }
}

export function writeStatementMemory(ownerId: string, memory: StatementMemory) {
  if (!ownerId || memory.rules.some(rule => rule.ownerId !== ownerId) || memory.history.some(entry => entry.ownerId !== ownerId)) {
    throw new Error('Invalid statement memory scope.');
  }
  localStorage.setItem(memoryKey(ownerId), JSON.stringify({ rules: memory.rules.slice(0, 300), history: memory.history.slice(0, 500) }));
}

export function addStatementRule(memory: StatementMemory, rule: StatementRule): StatementMemory {
  const prior = memory.rules.filter(item => item.merchantKey !== rule.merchantKey ||
    item.direction !== rule.direction || item.descriptionContains !== rule.descriptionContains);
  return { ...memory, rules: [rule, ...prior].slice(0, 300) };
}
