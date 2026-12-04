import { useEffect, useRef, useState } from 'react';

const updateInterval = 60 * 60 * 1000;

export default function PwaUpdate() {
  const [available, setAvailable] = useState(false);
  const activate = useRef<() => void>(() => {});

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

    const workers = navigator.serviceWorker;
    let registration: ServiceWorkerRegistration | undefined;
    let installing: ServiceWorker | null = null;
    let hadController = Boolean(workers.controller);
    let reloadRequested = false;
    let disposed = false;
    let lastCheck = 0;

    function showWaiting() {
      if (workers.controller && registration?.waiting) setAvailable(true);
    }

    function observeInstall() {
      installing?.removeEventListener('statechange', showWaiting);
      installing = registration?.installing ?? null;
      installing?.addEventListener('statechange', showWaiting);
    }

    function checkForUpdate() {
      if (!registration || !navigator.onLine || document.hidden || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      void registration.update().then(showWaiting).catch(() => {});
    }

    function controllerChanged() {
      if (reloadRequested) window.location.reload();
      else if (hadController) setAvailable(true);
      hadController = Boolean(workers.controller);
    }

    activate.current = () => {
      const waiting = registration?.waiting;
      if (!waiting) {
        window.location.reload();
        return;
      }
      reloadRequested = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
    };

    workers.addEventListener('controllerchange', controllerChanged);
    document.addEventListener('visibilitychange', checkForUpdate);
    window.addEventListener('focus', checkForUpdate);
    window.addEventListener('online', checkForUpdate);
    const interval = window.setInterval(checkForUpdate, updateInterval);

    void workers.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).then(result => {
      if (disposed) return;
      registration = result;
      registration.addEventListener('updatefound', observeInstall);
      observeInstall();
      showWaiting();
      checkForUpdate();
    }).catch(() => {});

    return () => {
      disposed = true;
      installing?.removeEventListener('statechange', showWaiting);
      registration?.removeEventListener('updatefound', observeInstall);
      workers.removeEventListener('controllerchange', controllerChanged);
      document.removeEventListener('visibilitychange', checkForUpdate);
      window.removeEventListener('focus', checkForUpdate);
      window.removeEventListener('online', checkForUpdate);
      window.clearInterval(interval);
    };
  }, []);

  if (!available) return null;
  return <aside className="expense-update" aria-label="Application update">
    <span role="status">An update is ready. Save any open edits before reloading.</span>
    <button type="button" className="phase-chip" onClick={() => activate.current()}>Reload app</button>
  </aside>;
}
