import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);
const DIST = path.join(__dirname, 'dist');
const UPSTREAM = (process.env.TULIPROX_BASE_URL || 'https://jokstream-tuliprox-engine-v6b1.onrender.com').replace(/\/+$/, '');
const USER = process.env.JOKSTREAM_LAB_USERNAME || '';
const PASS = process.env.JOKSTREAM_LAB_PASSWORD || '';

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function credentialsReady() { return Boolean(USER && PASS && UPSTREAM); }
function xtreamUrl(action) {
  const u = new URL('/player_api.php', UPSTREAM);
  u.searchParams.set('username', USER);
  u.searchParams.set('password', PASS);
  u.searchParams.set('action', action);
  return u;
}
const streamTelemetry = {
  activeStreams: 0,
  requests: 0,
  totalBytes: 0,
  currentKBps: 0,
  lastSampleAt: null,
  lastStatus: null
};
const catalogCache = new Map();
const catalogInflight = new Map();
const catalogStats = {
  get_live_categories: { hit: 0, miss: 0, coalesced: 0, stale: 0, retries: 0, upstreamFetches: 0, lastSuccessAt: null, lastError: null },
  get_live_streams: { hit: 0, miss: 0, coalesced: 0, stale: 0, retries: 0, upstreamFetches: 0, lastSuccessAt: null, lastError: null }
};
const CATALOG_RETRY_DELAYS = [1000, 2000, 3500, 5000, 7000, 10000, 14000, 16000];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchCatalogWhenReady(action) {
  let lastError;
  for (let attempt = 0; attempt <= CATALOG_RETRY_DELAYS.length; attempt += 1) {
    try {
      catalogStats[action].upstreamFetches += 1;
      const upstream = await fetch(xtreamUrl(action), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8000)
      });
      const body = await upstream.text();
      if (!upstream.ok) {
        const error = new Error('Upstream HTTP ' + upstream.status + ' · ' + body.slice(0, 180));
        error.status = upstream.status;
        throw error;
      }
      let data;
      try { data = JSON.parse(body); } catch { throw new Error('Tuliprox returned non-JSON catalogue data'); }
      if (!Array.isArray(data)) throw new Error('Unexpected Tuliprox catalogue shape');
      if (data.length === 0) throw new Error('Tuliprox catalogue is not ready yet (empty ' + action + ')');
      catalogStats[action].lastSuccessAt = new Date().toISOString();
      catalogStats[action].lastError = null;
      return data;
    } catch (error) {
      lastError = error;
      catalogStats[action].lastError = String(error?.message || error).slice(0, 220);
      if (error?.status && ![429, 502, 503, 504].includes(error.status)) break;
      if (attempt >= CATALOG_RETRY_DELAYS.length) break;
      catalogStats[action].retries += 1;
      await sleep(CATALOG_RETRY_DELAYS[attempt]);
    }
  }
  throw lastError || new Error('Tuliprox catalogue did not become ready');
}
async function catalog(res, action) {
  if (!credentialsReady()) return send(res, 503, { error: 'Tuliprox output credentials are not configured on this test service.' });
  const ttl = action === 'get_live_categories' ? 15 * 60 * 1000 : 5 * 60 * 1000;
  const cached = catalogCache.get(action);
  if (cached && Date.now() - cached.savedAt < ttl) {
    catalogStats[action].hit += 1;
    res.setHeader('x-jokstream-catalog-cache', 'HIT');
    return send(res, 200, cached.data);
  }
  if (catalogInflight.has(action)) {
    try {
      const data = await catalogInflight.get(action);
      catalogStats[action].coalesced += 1;
      res.setHeader('x-jokstream-catalog-cache', 'COALESCED');
      return send(res, 200, data);
    } catch (error) {
      return send(res, 502, { error: 'Tuliprox catalogue request failed', detail: error.message });
    }
  }
  catalogStats[action].miss += 1;
  const request = (async () => {
    const data = await fetchCatalogWhenReady(action);
    catalogCache.set(action, { data, savedAt: Date.now() });
    return data;
  })();
  catalogInflight.set(action, request);
  try {
    const data = await request;
    res.setHeader('x-jokstream-catalog-cache', 'MISS');
    return send(res, 200, data);
  } catch (error) {
    if (cached) {
      catalogStats[action].stale += 1;
      res.setHeader('x-jokstream-catalog-cache', 'STALE');
      return send(res, 200, cached.data);
    }
    return send(res, 502, { error: 'Tuliprox catalogue request failed', detail: error.message });
  } finally {
    if (catalogInflight.get(action) === request) catalogInflight.delete(action);
  }
}
async function stream(req, res, id, ext) {
  if (!credentialsReady()) return send(res, 503, { error: 'Tuliprox output credentials are not configured on this test service.' });
  const safeId = encodeURIComponent(id);
  const url = new URL('/live/' + encodeURIComponent(USER) + '/' + encodeURIComponent(PASS) + '/' + safeId + '.' + ext, UPSTREAM);
  const headers = {};
  if (req.headers.range) headers.range = req.headers.range;
  if (req.headers['user-agent']) headers['user-agent'] = req.headers['user-agent'];
  const controller = new AbortController();
  let bodyStream;
  try {
    const upstream = await fetch(url, { headers, redirect: 'follow', signal: controller.signal });
    const responseHeaders = {};
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified']) {
      const value = upstream.headers.get(key);
      if (value) responseHeaders[key] = value;
    }
    responseHeaders['cache-control'] = 'no-store';
    res.writeHead(upstream.status, responseHeaders);
    if (!upstream.body) return res.end();

    // A request's "close" event can fire as soon as its headers/body are consumed;
    // it does not mean the streaming response has been closed by the viewer.
    // Abort upstream only when the downstream response is actually abandoned.
    bodyStream = Readable.fromWeb(upstream.body);
    streamTelemetry.requests += 1;
    streamTelemetry.activeStreams += 1;
    streamTelemetry.lastStatus = upstream.status;
    let streamFinished = false;
    let sampleBytes = 0;
    let sampleStartedAt = Date.now();
    const finishStream = status => {
      if (streamFinished) return;
      streamFinished = true;
      streamTelemetry.activeStreams = Math.max(0, streamTelemetry.activeStreams - 1);
      streamTelemetry.currentKBps = 0;
      streamTelemetry.lastStatus = status;
    };
    bodyStream.on('data', chunk => {
      const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      streamTelemetry.totalBytes += size;
      sampleBytes += size;
      const stamp = Date.now();
      const elapsed = stamp - sampleStartedAt;
      if (elapsed >= 1000) {
        streamTelemetry.currentKBps = sampleBytes / 1024 / (elapsed / 1000);
        streamTelemetry.lastSampleAt = new Date(stamp).toISOString();
        sampleBytes = 0;
        sampleStartedAt = stamp;
      }
    });
    bodyStream.on('end', () => finishStream('upstream-ended'));
    res.on('finish', () => finishStream('complete'));
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
        bodyStream?.destroy();
        finishStream('client-disconnected');
      } else {
        finishStream('complete');
      }
    });
    bodyStream.on('error', error => {
      finishStream('stream-error');

      if (!res.destroyed) {
        if (!res.headersSent) send(res, 502, { error: 'Tuliprox stream body failed', detail: error.message });
        else res.destroy(error);
      }
    });
    bodyStream.pipe(res);
  } catch (error) {
    if (error?.name === 'AbortError' && res.destroyed) return;
    if (!res.headersSent) send(res, 502, { error: 'Tuliprox stream proxy failed', detail: error.message });
    else if (!res.destroyed) res.destroy(error);
  }
}
const mime = { '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.html':'text/html; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.woff2':'font/woff2' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health' || url.pathname === '/healthcheck') {
    return send(res, 200, { service: 'JOKSTREAM PLAYER LAB', status: 'ok', upstream: UPSTREAM, credentialsConfigured: credentialsReady() });
  }
  if (url.pathname === '/api/live/categories') return catalog(res, 'get_live_categories');
  if (url.pathname === '/api/live/streams') return catalog(res, 'get_live_streams');
  if (url.pathname === '/api/diagnostics') {
    const cache = {};
    for (const [action, stats] of Object.entries(catalogStats)) {
      const entry = catalogCache.get(action);
      cache[action] = {
        ...stats,
        ready: Boolean(entry && entry.data?.length),
        cached: Boolean(entry),
        ageSeconds: entry ? Math.max(0, Math.round((Date.now() - entry.savedAt) / 1000)) : null,
        inFlight: catalogInflight.has(action)
      };
    }
    const sampleFresh = streamTelemetry.lastSampleAt && Date.now() - Date.parse(streamTelemetry.lastSampleAt) < 5000;
    return send(res, 200, {
      service: 'JOKSTREAM PLAYER LAB',
      catalogueCache: cache,
      streamTelemetry: {
        ...streamTelemetry,
        currentKBps: sampleFresh ? Number(streamTelemetry.currentKBps.toFixed(1)) : 0
      },
      liveStreamBytesCached: false,
      p2pEnabled: false
    });
  }
  const match = url.pathname.match(/^\/stream\/([0-9]+)\.([a-zA-Z0-9]{2,8})$/);
  if (match) return stream(req, res, match[1], match[2].toLowerCase());

  const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(DIST, relative);
  if (!file.startsWith(DIST + path.sep) && file !== path.join(DIST, 'index.html')) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (error, data) => {
    if (error) {
      fs.readFile(path.join(DIST, 'index.html'), (fallbackError, html) => {
        if (fallbackError) return send(res, 503, 'Player Lab build is not ready', 'text/plain');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      });
      return;
    }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('JOKSTREAM PLAYER LAB listening on ' + PORT);
  console.log('Tuliprox upstream configured: ' + UPSTREAM);
  console.log('Tuliprox output credentials configured: ' + credentialsReady());
});
