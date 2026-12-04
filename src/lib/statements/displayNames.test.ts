import { expect, it, vi } from 'vitest';
import { statementPartyKey, validateStatementName } from './displayNames';
import { readStatementMemory, writeStatementMemory } from './memory';

it('remembers by an exact owner-scoped payment address and never by display name', async () => {
  const first = await statementPartyKey('first-owner', 'bluebird@okaxis');
  const different = await statementPartyKey('first-owner', 'bluebird@okhdfcbank');
  expect(first).not.toBe(different);
  expect(first).not.toBe(await statementPartyKey('other-owner', 'bluebird@okaxis'));
  expect(first).toBe(await statementPartyKey('first-owner', 'Bluebird@OKAXIS'));
  expect(await statementPartyKey('first-owner', 'Same Display Name')).toBeUndefined();

  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  try {
    writeStatementMemory('first-owner', { rules: [], history: [], displayNames: { [first!]: 'Bluebird Stationery' } });
    expect(readStatementMemory('first-owner').displayNames?.[first!]).toBe('Bluebird Stationery');
    expect(readStatementMemory('first-owner').displayNames?.[different!]).toBeUndefined();
    expect(readStatementMemory('other-owner').displayNames?.[first!]).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});

it('sanitizes private identifiers and delimiters without clipping valid long names', () => {
  const name = 'Synthetic Counterparty '.repeat(40).trim();
  expect(validateStatementName(name + ' [sample@okaxis] +91 9876543210')).toBe(name);
  expect(() => validateStatementName(name.repeat(20))).toThrow(/field limit/);
});
