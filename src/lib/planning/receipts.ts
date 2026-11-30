import type { Transaction } from '@powersync/web';
import { powerSync } from '../powersync/db';
import { backendConfigured, supabase } from '../supabase/client';
import { isDemo } from '../owner';
import { fromBase64, toBase64 } from '../privateFiles';

export type Receipt = { id: string; user_id: string; transaction_id: string; name: string; mime: string; size: number; uploaded: number; removed: number; created_at: string; has_local?: number };
export const maximumReceiptBytes = 2_500_000;
const bucket = 'expense-receipts';

export async function prepareReceipt(file: File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size || file.size > 8_000_000) {
    throw new Error('Select a PNG, JPG or WebP image under 8 MB.');
  }
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); }
  catch { throw new Error('This image could not be decoded.'); }
  try {
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 2000 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot prepare the image.');
    context.fillStyle = 'white';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/jpeg',0.82));
    if (!blob || blob.size > maximumReceiptBytes) throw new Error('This receipt is too large after compression.');
    const name = file.name.replace(/\.[^.]+$/, '').slice(0,100) || 'Receipt';
    return { name: name + '.jpg', size: blob.size, mime: 'image/jpeg', content: toBase64(new Uint8Array(await blob.arrayBuffer())) };
  } finally { image.close(); }
}

export async function insertReceipt(tx: Transaction, owner: string, transactionId: string, id: string, receipt: Awaited<ReturnType<typeof prepareReceipt>>) {
  if (!await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [transactionId,owner])) throw new Error('Choose an available transaction.');
  await tx.execute('INSERT INTO receipts (id,user_id,transaction_id,name,mime,size,uploaded,removed,created_at) VALUES (?,?,?,?,?,?,0,0,?)',
    [id,owner,transactionId,receipt.name,receipt.mime,receipt.size,new Date().toISOString()]);
  await tx.execute('INSERT INTO receipt_files (id,user_id,content) VALUES (?,?,?)', [id,owner,receipt.content]);
}

export async function localReceipt(owner: string, id: string) {
  const data = await powerSync.getOptional<{ content:string }>('SELECT content FROM receipt_files WHERE id=? AND user_id=?', [id,owner]);
  return data ? new Blob([fromBase64(data.content)],{ type:'image/jpeg' }) : null;
}

export function receiptsFor(owner: string, transaction: string) {
  return powerSync.getAll<Receipt>(
    'SELECT r.*, CASE WHEN f.id IS NULL THEN 0 ELSE 1 END AS has_local FROM receipts r LEFT JOIN receipt_files f ON f.id=r.id AND f.user_id=r.user_id WHERE r.user_id=? AND r.transaction_id=? ORDER BY r.created_at DESC',
    [owner,transaction]);
}

const pathFor = (owner: string,id: string) => owner + '/' + id + '.jpg';

async function requireStorage(owner: string) {
  if (isDemo || !backendConfigured) throw new Error('This workspace stores receipts on this device. Private storage is unavailable here.');
  if (!navigator.onLine) throw new Error('Offline. The receipt action is queued for retry.');
  const { data } = await supabase.auth.getSession();
  if (data.session?.user.id !== owner) throw new Error('Sign in to the original workspace before transferring the receipt.');
}

export async function uploadReceipt(owner: string, id: string) {
  const row = await powerSync.getOptional<Receipt>('SELECT * FROM receipts WHERE id=? AND user_id=? AND removed=0',[id,owner]);
  if (!row) throw new Error('This receipt is unavailable.');
  const blob = await localReceipt(owner,id);
  if (!blob) throw new Error('The receipt file is missing from this device.');
  await powerSync.execute('UPDATE receipts SET uploaded=-1 WHERE id=? AND user_id=? AND removed=0', [id,owner]);
  await requireStorage(owner);
  const result = await supabase.storage.from(bucket).upload(pathFor(owner,id),blob,{ contentType:'image/jpeg',upsert:true });
  if (result.error) throw new Error('Upload could not complete. Check private storage, then retry.');
  const current = await powerSync.getOptional<Receipt>('SELECT * FROM receipts WHERE id=? AND user_id=?', [id,owner]);
  if (current?.removed) { await finishRemoval(owner,id); return; }
  await powerSync.execute('UPDATE receipts SET uploaded=1 WHERE id=? AND user_id=? AND removed=0',[id,owner]);
}

export async function downloadReceipt(owner: string, id: string) {
  const row = await powerSync.getOptional<Receipt>('SELECT * FROM receipts WHERE id=? AND user_id=? AND removed=0 AND uploaded=1',[id,owner]);
  if (!row) throw new Error('This file is unavailable in private storage.');
  await requireStorage(owner);
  const { data,error } = await supabase.storage.from(bucket).download(pathFor(owner,id), {}, { cache: 'no-store' });
  if (error || !data || data.size > maximumReceiptBytes || data.type !== 'image/jpeg') throw new Error('The receipt could not be downloaded.');
  await powerSync.writeTransaction(async tx => {
    if (!await tx.getOptional('SELECT id FROM receipts WHERE id=? AND user_id=? AND removed=0',[id,owner])) throw new Error('The receipt was removed.');
    if (!await tx.getOptional('SELECT id FROM receipt_files WHERE id=? AND user_id=?',[id,owner])) {
      await tx.execute('INSERT INTO receipt_files (id,user_id,content) VALUES (?,?,?)',[id,owner,toBase64(new Uint8Array(await data.arrayBuffer()))]);
    }
  });
  return data;
}

async function finishRemoval(owner: string,id: string) {
  await requireStorage(owner);
  const result = await supabase.storage.from(bucket).remove([pathFor(owner,id)]);
  if (result.error) throw new Error('Private storage removal is pending. Retry when storage is available.');
  await powerSync.execute('UPDATE receipts SET uploaded=0 WHERE id=? AND user_id=? AND removed=1',[id,owner]);
}

export async function removeReceipt(owner: string,id: string) {
  const state = await powerSync.writeTransaction(async tx => {
    const row = await tx.getOptional<Receipt>('SELECT * FROM receipts WHERE id=? AND user_id=?',[id,owner]);
    if (!row) return 0;
    await tx.execute('UPDATE receipts SET removed=1 WHERE id=? AND user_id=?',[id,owner]);
    await tx.execute('DELETE FROM receipt_files WHERE id=? AND user_id=?',[id,owner]);
    return row.uploaded;
  });
  if (state) await finishRemoval(owner,id);
}
