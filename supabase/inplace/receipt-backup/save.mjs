const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const userIdFormat = new RegExp(`^${uuid}$`);
const fileName = new RegExp(`^${uuid}\\.jpg$`);
const maximumBytes = 2_500_000;

export async function receiptInventory(bucket, owner) {
  if (!userIdFormat.test(owner)) throw new Error('Invalid owner');
  const files = new Map();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const { data, error } = await bucket.list(owner, { limit, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error || !Array.isArray(data)) throw new Error('Storage listing unavailable');
    for (const item of data) {
      const size = item.metadata?.size;
      if (!fileName.test(item.name) || !item.id || !item.updated_at || files.has(item.name) ||
          !Number.isSafeInteger(size) || size < 1 || size > maximumBytes || item.metadata.mimetype !== 'image/jpeg') {
        throw new Error('Unexpected receipt path or metadata');
      }
      files.set(item.name, { name: item.name, id: item.id, size, version: item.updated_at, etag: item.metadata.eTag ?? null });
    }
    if (data.length < limit) return [...files.values()];
  }
}

async function writeFile(directory, name, content) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(content);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
  return handle.getFile();
}

export async function sha256(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function backupReceipts(bucket, owner, expected, destination) {
  const before = await receiptInventory(bucket, owner);
  if (JSON.stringify(before) !== JSON.stringify(expected) || !before.length) throw new Error('Receipt inventory changed');
  const label = `expense-receipts-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID()}`;
  const backup = await destination.getDirectoryHandle(label, { create: true });
  const folder = await backup.getDirectoryHandle(owner, { create: true });
  const files = [];
  for (const item of before) {
    const path = `${owner}/${item.name}`;
    const { data, error } = await bucket.download(path, {}, { cache: 'no-store' });
    if (error || data?.type !== 'image/jpeg' || data.size !== item.size) throw new Error('Receipt file missing or unexpected');
    const image = await createImageBitmap(data);
    image.close();
    const digest = await sha256(data);
    const saved = await writeFile(folder, item.name, data);
    if (saved.size !== data.size || await sha256(saved) !== digest) throw new Error('Saved file failed verification');
    files.push({ path, size: data.size, sha256: digest });
  }
  if (JSON.stringify(await receiptInventory(bucket, owner)) !== JSON.stringify(before)) throw new Error('Receipt inventory changed during backup');
  const manifest = JSON.stringify({ bucket: 'expense-receipts', files }, null, 2);
  const savedManifest = await writeFile(backup, 'receipt-backup-manifest.json', manifest);
  if (await savedManifest.text() !== manifest) throw new Error('Manifest failed verification');
  return files.length;
}
