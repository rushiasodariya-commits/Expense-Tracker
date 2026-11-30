const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const iterations = 600_000;
export function toBase64(bytes: Uint8Array<ArrayBuffer>) {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}
export const fromBase64 = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));

async function secret(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits', 'deriveKey']);
  return { material, params: { name: 'PBKDF2', hash: 'SHA-256', salt, iterations } };
}

export async function pinHash(pin: string, salt: string) {
  const { material, params } = await secret(pin, fromBase64(salt));
  return toBase64(new Uint8Array(await crypto.subtle.deriveBits(params, material, 256)));
}

export async function makePin(pin: string) {
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await pinHash(pin, salt) };
}

const format = 'expense-tracker-encrypted-v1';
export async function encryptBackup(text: string, password: string) {
  if (password.length < 12) throw new Error('Use a password of at least 12 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { material, params } = await secret(password, salt);
  const key = await crypto.subtle.deriveKey(params, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format) }, key, encoder.encode(text));
  return { format, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

export function encryptedFile(value: unknown): value is { format: string; salt: string; iv: string; data: string } {
  return Boolean(value && typeof value === 'object' && 'format' in value && value.format === format
    && 'salt' in value && typeof value.salt === 'string' && 'iv' in value && typeof value.iv === 'string'
    && 'data' in value && typeof value.data === 'string');
}

export async function decryptBackup(value: { salt: string; iv: string; data: string }, password: string) {
  const salt = fromBase64(value.salt);
  const iv = fromBase64(value.iv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid encrypted backup header.');
  const { material, params } = await secret(password, salt);
  const key = await crypto.subtle.deriveKey(params, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    return decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format) }, key, fromBase64(value.data)));
  } catch { throw new Error('Incorrect password or damaged backup.'); }
}

export function csvCell(value: unknown) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function downloadFile(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
