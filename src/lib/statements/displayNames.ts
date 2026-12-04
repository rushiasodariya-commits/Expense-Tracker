import { sanitizeStatementName } from './accounting';

// A storage guard with room for normalized source text. Long names are rejected, never shortened.
export const maxStatementNameLength = 6_144;

export function validateStatementName(value: string) {
  const name = sanitizeStatementName(value.replace(/\+91[ -]?[6-9]\d{4}[ -]?\d{5}\b/g, ' '));
  if (!name || name.length > maxStatementNameLength) {
    throw new Error('Enter a display name within the statement field limit.');
  }
  return name;
}

export async function statementPartyKey(ownerId: string, merchantId?: string) {
  // A full payment address can identify a counterparty. A name or masked number cannot.
  if (!ownerId || !merchantId || !/^[\w.-]+@[a-z][a-z\d]+$/i.test(merchantId)) return undefined;
  const digest = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(['expense-statement-display-v1', ownerId, merchantId.toLowerCase()])));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
