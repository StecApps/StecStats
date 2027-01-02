// StecStats service worker.
// - Pages: always ask the server first, so a publish shows up on the next open.
//   Fall back to the saved app shell with no signal.
// - Built files (/assets/): their names change with every publish, so a saved
//   copy is always right and opens instantly.
// - Never touches /api, uploads, video or other websites.
const SHELL_CACHE = "stec-shell-v3";
const ASSET_CACHE = "stec-assets-v1";
const MAX_ASSETS = 150;
const SHELL = ["/", "/site.webmanifest", "/icon-192.png", "/logo.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const keep = [SHELL_CACHE, ASSET_CACHE];
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !keep.includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// The host answers a missing file with the home page, so check what came back.
function isRealFile(response) {
  return response.ok && response.type === "basic" &&
    !(response.headers.get("content-type") || "").includes("text/html");
}

async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((key) => cache.delete(key)));
}

async function fromAssets(request) {
  const cache = await caches.open(ASSET_CACHE);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (isRealFile(response)) {
    await cache.put(request, response.clone()).then(() => trim(cache)).catch(() => {});
  }
  return response;
}

// The host sends no caching rule, so a browser may reuse its own saved page for
// an hour or more after a publish. "no-cache" makes it check with the server.
async function fromShell(request) {
  try {
    const response = await fetch(request.url, { cache: "no-cache", credentials: "same-origin", redirect: "manual" });
    if (response.ok && response.type === "basic") {
      const copy = response.clone();
      caches.open(SHELL_CACHE).then((cache) => cache.put("/", copy)).catch(() => {});
    }
    return response;
  } catch (error) {
    const saved = await caches.match("/", { cacheName: SHELL_CACHE });
    if (saved) return saved;
    throw error;
  }
}

async function fromNetwork(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const saved = await caches.match(request);
    if (saved) return saved;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/version.json" || request.headers.has("range")) return;

  // Standalone files such as /print-cards.html are pages of their own.
  if (request.mode === "navigate") {
    if (/\.[a-z0-9]+$/i.test(url.pathname)) return;
    event.respondWith(fromShell(request));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(fromAssets(request));
  } else {
    event.respondWith(fromNetwork(request));
  }
});
