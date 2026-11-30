const cacheName = 'expense-share-opt-in-v1';
const marker = () => new URL('share-opt-in', new URL(import.meta.env.BASE_URL, location.origin)).href;

export async function sharedInboxOwner() {
  return (await (await caches.open(cacheName)).match(marker()))?.text();
}
export async function setSharedInbox(owner: string, active: boolean) {
  const cache = await caches.open(cacheName);
  if (active) await cache.put(marker(), new Response(owner));
  else await cache.delete(marker());
}
export async function takeShare(owner: string, token: string): Promise<{ text?: string; image?: File }> {
  if (!navigator.serviceWorker.controller) return {};
  const channel = new MessageChannel();
  const result = new Promise<{ text?: string; image?: File }>(resolve => {
    const finish = (payload: { text?: string; image?: File }) => { channel.port1.close(); resolve(payload); };
    const timeout = setTimeout(() => finish({}), 2000);
    channel.port1.onmessage = event => { clearTimeout(timeout); finish(event.data ?? {}); };
  });
  navigator.serviceWorker.controller.postMessage({ kind: 'expense-take-share', token, owner }, [channel.port2]);
  return result;
}
