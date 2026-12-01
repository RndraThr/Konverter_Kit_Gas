// Keeps the files of the pages, so they open without a connection. Never an
// answer of the API and never a photo of anyone: those are the page's own
// business (frontend/src/lib/offline), with limits and an end.
const SHELL = 'konkit-shell-v1';
const FILES = 'konkit-files-v1';
const EXAMPLES = 'konkit-examples-v1';
const MAX_EXAMPLES = 30;
const PAGE = '/dashboard';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const known = [SHELL, FILES, EXAMPLES];
  for (const name of await caches.keys()) if (name.startsWith('konkit-') && !known.includes(name)) await caches.delete(name);
  await self.clients.claim();
})()));

const fits = (response) => response.ok && response.type === 'basic' && !response.redirected;

async function page(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(8000) });
    if (fits(response)) await cache.put(PAGE, response.clone());
    return response;
  } catch (error) {
    const kept = await cache.match(PAGE);
    if (kept) return kept;
    throw error;
  }
}

async function file(request) {
  const cache = await caches.open(FILES);
  const kept = await cache.match(request, { ignoreSearch: true });
  if (kept) return kept;
  const response = await fetch(request);
  if (fits(response)) await cache.put(request, response.clone());
  return response;
}

async function example(request) {
  const cache = await caches.open(EXAMPLES);
  const kept = await cache.match(request);
  if (kept) return kept;
  const response = await fetch(request);
  if (fits(response)) {
    await cache.put(request, response.clone());
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_EXAMPLES))) await cache.delete(old);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && (url.pathname === PAGE || url.pathname.startsWith(`${PAGE}/`))) event.respondWith(page(request));
  else if (url.pathname.startsWith('/static/app/')) event.respondWith(file(request));
  else if (/^\/api\/v1\/documentation-examples\/[^/]+\/image$/.test(url.pathname)) event.respondWith(example(request));
});

// The files in use now; those of an older version go, the KTP reader stays.
self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'keep') return;
  event.waitUntil((async () => {
    const cache = await caches.open(FILES);
    const shell = await (await caches.open(SHELL)).match(PAGE);
    const html = shell ? await shell.text() : '';
    const files = new Set([...event.data.files, ...(html.match(/\/static\/app\/[^"']+/g) || [])]);
    for (const path of files) if (!(await cache.match(path))) await cache.add(path).catch(() => undefined);
    const entry = /\/static\/app\/assets\/[^"']+\.js/.exec(html);
    const last = await cache.match('/__entry');
    const before = last ? await last.text() : '';
    if (entry && before && before !== entry[0]) for (const key of await cache.keys()) {
      const path = new URL(key.url).pathname;
      if (path.startsWith('/static/app/assets/') && !files.has(path)) await cache.delete(key);
    }
    if (entry) await cache.put('/__entry', new Response(entry[0]));
    if (!shell) await caches.open(SHELL).then((c) => c.add(PAGE)).catch(() => undefined);
  })());
});
