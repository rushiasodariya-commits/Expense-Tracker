/* global self, caches, Response, File, URL, crypto */
const shareScope = self.registration.scope;
const shareEndpoint = new URL('receive-share', shareScope).href;
const shareMarker = new URL('share-opt-in', shareScope).href;
const deliveries = new Map();

self.addEventListener('fetch', event => {
  if (event.request.method !== 'POST' || event.request.url !== shareEndpoint) return;
  event.respondWith((async () => {
    const cache = await caches.open('expense-share-opt-in-v1');
    const owner = await (await cache.match(shareMarker))?.text();
    const app = new URL('./', shareScope);
    app.hash = '/automation?share=unavailable';
    if (owner) {
      try {
        const form = await event.request.formData();
        const text = [form.get('text'), form.get('title'), form.get('url')].filter(value => typeof value === 'string').join('\n').slice(0, 12000);
        const file = form.get('image');
        const image = file instanceof File && /^image\/(?:png|jpeg|webp)$/.test(file.type) && file.size <= 8000000 ? file : undefined;
        if (text || image) {
          const token = crypto.randomUUID();
          deliveries.clear();
          deliveries.set(token, { owner, expires: Date.now() + 120000, payload: { text, image } });
          setTimeout(() => deliveries.delete(token), 120000);
          app.hash = '/automation?share=' + token;
        }
      } catch { /* An unsupported share opens the manual importer. */ }
    }
    return Response.redirect(app.href, 303);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.kind !== 'expense-take-share' || !event.ports[0]) return;
  const { token, owner } = event.data;
  event.waitUntil((async () => {
    const cache = await caches.open('expense-share-opt-in-v1');
    const enabledOwner = await (await cache.match(shareMarker))?.text();
    const item = deliveries.get(token);
    const allowed = item && owner === enabledOwner && owner === item.owner && Date.now() < item.expires;
    if (allowed || (item && Date.now() >= item.expires)) deliveries.delete(token);
    event.ports[0].postMessage(allowed ? item.payload : {});
  })());
});
