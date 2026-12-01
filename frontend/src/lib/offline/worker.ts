/**
 * The service worker keeps the files of the page, so it opens without a
 * connection. Only in a built page: the live one of the developer has none.
 */
export async function startWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const ready = await navigator.serviceWorker.ready;
    // What was loaded before it was in charge, the rest it sees by itself.
    const loaded = performance.getEntriesByType('resource').map((entry) => new URL(entry.name)).filter((url) => url.origin === window.location.origin && url.pathname.startsWith('/static/app/')).map((url) => url.pathname);
    ready.active?.postMessage({ type: 'keep', files: [...new Set(loaded)] });
  } catch { /* The page works without it, only not offline. */ }
}

/** The parts a number needs that are loaded on demand. */
export async function warmParts() {
  if (!import.meta.env.PROD) return;
  await Promise.allSettled([import('../../features/distribution/ktpReader'), import('../../features/distribution/BarcodeScanner'), import('../../features/camera/WatermarkCamera'), import('tesseract.js')]);
  await startWorker();
}
