import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
const FFMPEG_BIN = process.env.FFMPEG_PATH || '/usr/bin/ffmpeg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);
const DIST = path.join(__dirname, 'dist');
const UPSTREAM = (process.env.TULIPROX_BASE_URL || 'https://jokstream-tuliprox-engine-v6b1.onrender.com').replace(/\/+$/, '');
const EDGE_ENGINE = (process.env.JOKSTREAM_EDGE_ENGINE_URL || 'https://jokstream-edge-catalog-test.abdonarjah.workers.dev').replace(/\/+$/, '');
const USER = process.env.JOKSTREAM_LAB_USERNAME || process.env.JOKSTREAM_OUTPUT_USERNAME || process.env.TULIPROX_USERNAME || '';
const PASS = process.env.JOKSTREAM_LAB_PASSWORD || process.env.JOKSTREAM_OUTPUT_PASSWORD || process.env.TULIPROX_PASSWORD || '';
const ADMIN_USER = process.env.ZEST_ADMIN_USERNAME || '';
const ADMIN_PASS = process.env.ZEST_ADMIN_PASSWORD || '';
const clientTelemetry = new Map();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function credentialsReady() { return Boolean(USER && PASS && UPSTREAM); }
function adminAuthorized(req, res) {
  if (!ADMIN_USER || !ADMIN_PASS) { send(res, 503, { error: 'admin_credentials_not_configured' }); return false; }
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Basic\s+(.+)$/i);
  let suppliedUser = '', suppliedPass = '';
  try {
    if (match) {
      const decoded = Buffer.from(match[1], 'base64').toString('utf8');
      const split = decoded.indexOf(':');
      suppliedUser = split >= 0 ? decoded.slice(0, split) : '';
      suppliedPass = split >= 0 ? decoded.slice(split + 1) : '';
    }
  } catch {}
  const equal = (a, b) => {
    const left = Buffer.from(String(a)), right = Buffer.from(String(b));
    return left.length === right.length && timingSafeEqual(left, right);
  };
  if (!equal(suppliedUser, ADMIN_USER) || !equal(suppliedPass, ADMIN_PASS)) {
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'www-authenticate': 'Basic realm="Zest private monitor"', 'cache-control': 'no-store' });
    res.end('Authentication required');
    return false;
  }
  return true;
}
function safeText(value, limit = 500) {
  let output = String(value ?? '');
  for (const secret of [USER, PASS, USER && encodeURIComponent(USER), PASS && encodeURIComponent(PASS)]) {
    if (secret) output = output.split(secret).join('[redacted]');
  }
  return output.replace(/https?:\/\/\S+/gi, '[upstream]').slice(0, limit);
}
function xtreamUrl(action, base = UPSTREAM) {
  const u = new URL('/player_api.php', base);
  u.searchParams.set('username', USER);
  u.searchParams.set('password', PASS);
  u.searchParams.set('action', action);
  return u;
}
async function fetchCatalogWithFailover(action) {
  const bases = [UPSTREAM, ...BACKUP_UPSTREAMS];
  let lastError;
  for (let index = 0; index < bases.length; index += 1) {
    try {
      const response = await fetch(xtreamUrl(action, bases[index]), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8000)
      });
      if (response.status < 500 || index === bases.length - 1) return response;
      try { await response.body?.cancel(); } catch {}
      lastError = new Error('Tuliprox catalogue upstream HTTP ' + response.status);
    } catch (error) {
      lastError = error;
      if (index === bases.length - 1) throw error;
    }
  }
  throw lastError || new Error('No Tuliprox catalogue origin is available');
}
const activeStreamStates = new Map();
let nextStreamTelemetryId = 1;
let activeAacTranscodes = 0;
const MAX_AAC_TRANSCODES = 1; // Keep the free test instance protected.
const streamTelemetry = {
  activeStreams: 0,
  requests: 0,
  totalBytes: 0,
  currentKBps: 0,
  lastSampleAt: null,
  lastStatus: null,
  lastStreamEnd: null
};
function updateStreamRates() {
  streamTelemetry.activeStreams = activeStreamStates.size;
  streamTelemetry.currentKBps = [...activeStreamStates.values()].reduce((sum, state) => sum + state.currentKBps, 0);
}
const EDGE_CATALOG_SOURCE = process.env.JOKSTREAM_CATALOG_SOURCE === 'edge' && process.env.JOKSTREAM_ENABLE_D1_CATALOG === 'true';
const EDGE_STREAM_PROXY = process.env.JOKSTREAM_STREAM_SOURCE !== 'direct';
const BACKUP_UPSTREAMS = String(process.env.TULIPROX_BACKUP_BASE_URL || '').split(',').map(value => value.trim().replace(/\/+$/, '')).filter(Boolean);
const STREAM_SIGNING_SECRET = process.env.STREAM_SIGNING_SECRET || randomBytes(32).toString('hex');
const STREAM_TICKET_TTL_SECONDS = 12 * 60 * 60;
const MAX_HLS_SESSIONS = Math.max(1, Math.min(4, Number(process.env.MAX_HLS_SESSIONS) || 2));
const HLS_SEGMENT_SECONDS = Math.max(2, Math.min(8, Number(process.env.HLS_SEGMENT_SECONDS) || 4));
const HLS_SESSIONS = new Map();
const HLS_STARTING = new Map();
const edgeCatalogCache = new Map();
const edgeCatalogInflight = new Map();

async function fetchEdgeJson(pathname) {
  const response = await fetch(EDGE_ENGINE + pathname, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error('Cloudflare Engine HTTP ' + response.status + ' · ' + (await response.text()).slice(0, 180));
  return response.json();
}

async function edgeCatalog(action) {
  const cached = edgeCatalogCache.get(action);
  const ttl = action === 'get_live_categories' ? 5 * 60 * 1000 : 3 * 60 * 1000;
  if (cached && Date.now() - cached.savedAt < ttl) return cached.data;
  if (edgeCatalogInflight.has(action)) return edgeCatalogInflight.get(action);
  const request = (async () => {
    if (action === 'get_live_categories') {
      const result = await fetchEdgeJson('/api/v1/live/categories');
      if (!result.ok || !Array.isArray(result.data)) throw new Error('Cloudflare live categories response is invalid');
      const data = result.data.map(row => ({ category_id: row.category_id, category_name: row.category_name }));
      edgeCatalogCache.set(action, { data, savedAt: Date.now() });
      return data;
    }
    const first = await fetchEdgeJson('/api/v1/live/items?page=1&limit=100');
    if (!first.ok || !Array.isArray(first.items)) throw new Error('Cloudflare live items response is invalid');
    const pages = Math.max(1, Number(first.pages || 1));
    const data = first.items.slice();
    for (let start = 2; start <= pages; start += 4) {
      const batch = [];
      for (let page = start; page < Math.min(start + 4, pages + 1); page += 1) {
        batch.push(fetchEdgeJson('/api/v1/live/items?page=' + page + '&limit=100'));
      }
      const results = await Promise.all(batch);
      for (const result of results) {
        if (!result.ok || !Array.isArray(result.items)) throw new Error('Cloudflare live items page is invalid');
        data.push(...result.items);
      }
    }
    if (Number(first.total || 0) && data.length !== Number(first.total)) {
      throw new Error('Cloudflare catalogue is incomplete · received ' + data.length + ' of ' + first.total);
    }
    edgeCatalogCache.set(action, { data, savedAt: Date.now() });
    return data;
  })();
  edgeCatalogInflight.set(action, request);
  try { return await request; }
  finally { if (edgeCatalogInflight.get(action) === request) edgeCatalogInflight.delete(action); }
}

const catalogCache = new Map();
const catalogInflight = new Map();
const catalogStats = {
  get_live_categories: { hit: 0, miss: 0, coalesced: 0, stale: 0, retries: 0, upstreamFetches: 0, lastSuccessAt: null, lastError: null, lastResponseShape: null },
  get_live_streams: { hit: 0, miss: 0, coalesced: 0, stale: 0, retries: 0, upstreamFetches: 0, lastSuccessAt: null, lastError: null, lastResponseShape: null }
};
const CATALOG_RETRY_DELAYS = [1000, 2000, 3500, 5000, 7000, 10000, 14000, 16000];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchCatalogWhenReady(action) {
  let lastError;
  for (let attempt = 0; attempt <= CATALOG_RETRY_DELAYS.length; attempt += 1) {
    try {
      catalogStats[action].upstreamFetches += 1;
      const upstream = await fetchCatalogWithFailover(action);
      const body = await upstream.text();
      if (!upstream.ok) {
        const error = new Error('Upstream HTTP ' + upstream.status + ' · ' + safeText(body, 180));
        error.status = upstream.status;
        throw error;
      }
      let data;
      try { data = JSON.parse(body); } catch { throw new Error('Tuliprox returned non-JSON catalogue data'); }
      catalogStats[action].lastResponseShape = Array.isArray(data)
        ? 'array[' + data.length + ']'
        : data && typeof data === 'object'
          ? 'object{' + Object.keys(data).slice(0, 8).join(',') + '}'
          : typeof data;
      if (!Array.isArray(data)) {
        const detail = data && typeof data === 'object' ? String(data.error || data.message || data.detail || '') : '';
        if (/no live entries|id mapping|not ready|rebuild|warming/i.test(detail)) {
          throw new Error('Tuliprox catalogue is warming up · ' + detail.slice(0, 140));
        }
        throw new Error('Unexpected Tuliprox catalogue shape · ' + (detail || catalogStats[action].lastResponseShape));
      }
      if (data.length === 0) throw new Error('Tuliprox catalogue is not ready yet (empty ' + action + ')');
      catalogStats[action].lastSuccessAt = new Date().toISOString();
      catalogStats[action].lastError = null;
      return data;
    } catch (error) {
      lastError = error;
      catalogStats[action].lastError = safeText(error?.message || error, 220);
      if (error?.status && ![429, 502, 503, 504].includes(error.status)) break;
      if (attempt >= CATALOG_RETRY_DELAYS.length) break;
      catalogStats[action].retries += 1;
      await sleep(CATALOG_RETRY_DELAYS[attempt]);
    }
  }
  throw lastError || new Error('Tuliprox catalogue did not become ready');
}
async function getCatalogData(action, force = false) {
  if (EDGE_CATALOG_SOURCE) return edgeCatalog(action);
  if (!credentialsReady()) throw Object.assign(new Error('Tuliprox output credentials are not configured'), { status: 503 });
  const ttl = action === 'get_live_categories' ? 15 * 60 * 1000 : 5 * 60 * 1000;
  const cached = catalogCache.get(action);
  if (!force && cached && Date.now() - cached.savedAt < ttl) { catalogStats[action].hit += 1; return cached.data; }
  if (catalogInflight.has(action)) { catalogStats[action].coalesced += 1; return catalogInflight.get(action); }
  catalogStats[action].miss += 1;
  const request = fetchCatalogWhenReady(action).then(data => { catalogCache.set(action, { data, savedAt: Date.now() }); return data; });
  catalogInflight.set(action, request);
  try { return await request; }
  catch (error) {
    if (cached?.data?.length) { catalogStats[action].stale += 1; return cached.data; }
    throw error;
  } finally { if (catalogInflight.get(action) === request) catalogInflight.delete(action); }
}
async function catalogPage(res, url) {
  try {
    const page = Math.max(1, Number(url.searchParams.get('page') || 1));
    const limit = Math.max(50, Math.min(500, Number(url.searchParams.get('limit') || 500)));
    const [streams, categories] = await Promise.all([
      getCatalogData('get_live_streams', url.searchParams.get('refresh') === '1'),
      getCatalogData('get_live_categories', url.searchParams.get('refresh') === '1')
    ]);
    const categoryMap = new Map(categories.map(row => [String(row.category_id ?? row.categoryId ?? ''), row.category_name || row.name || 'Other']));
    const start = (page - 1) * limit;
    const items = streams.slice(start, start + limit).map(row => ({
      ...row,
      category_name: row.category_name || row.categoryName || categoryMap.get(String(row.category_id ?? row.categoryId ?? '')) || 'Other'
    }));
    return send(res, 200, {
      ok: true, page, limit, total: streams.length,
      pages: Math.max(1, Math.ceil(streams.length / limit)),
      items,
      categories: page === 1 ? categories : [],
      source: 'tuliprox-direct'
    });
  } catch (error) {
    console.error('ZEST_CATALOG_FAILURE:', safeText(error?.message || error, 300));
    return send(res, error?.status || 502, { ok: false, error: 'live_catalog_unavailable', detail: safeText(error?.message || error, 300) });
  }
}
async function catalog(res, action) {
  if (EDGE_CATALOG_SOURCE) {
    try {
      const data = await edgeCatalog(action);
      res.setHeader('x-jokstream-catalog-source', 'cloudflare-d1');
      return send(res, 200, data);
    } catch (error) {
      console.error('EDGE_CATALOG_FAILED:', error.message);
      return send(res, 502, { error: 'Cloudflare Engine catalogue request failed', detail: safeText(error.message) });
    }
  }
  if (!credentialsReady()) return send(res, 503, { error: 'Tuliprox output credentials are not configured on this service.' });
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
      return send(res, 502, { error: 'Tuliprox catalogue request failed', detail: safeText(error.message) });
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
    return send(res, 502, { error: 'Tuliprox catalogue request failed', detail: safeText(error.message) });
  } finally {
    if (catalogInflight.get(action) === request) catalogInflight.delete(action);
  }
}
async function fetchDirectTuliprox(id, ext, headers = {}, signal) {
  const bases = [UPSTREAM, ...BACKUP_UPSTREAMS];
  let lastError;
  for (let index = 0; index < bases.length; index += 1) {
    const target = new URL('/live/' + encodeURIComponent(USER) + '/' + encodeURIComponent(PASS) + '/' + encodeURIComponent(id) + '.' + ext, bases[index]);
    try {
      const response = await fetch(target, { headers, redirect: 'follow', signal });
      if (response.status < 500 || index === bases.length - 1) return response;
      try { await response.body?.cancel(); } catch {}
      lastError = new Error('Tuliprox upstream HTTP ' + response.status);
    } catch (error) {
      lastError = error;
      if (signal?.aborted || index === bases.length - 1) throw error;
    }
  }
  throw lastError || new Error('No Tuliprox upstream is available');
}
async function fetchLiveStream(id, ext, headers = {}, signal) {
  if (EDGE_STREAM_PROXY) {
    try {
      const workerUrl = new URL('/stream/live/' + encodeURIComponent(id) + '.' + ext, EDGE_ENGINE);
      const workerResponse = await fetch(workerUrl, { headers, redirect: 'follow', signal });
      if (workerResponse.ok) return workerResponse;
      try { await workerResponse.body?.cancel(); } catch {}
      return await fetchDirectTuliprox(id, ext, headers, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      return fetchDirectTuliprox(id, ext, headers, signal);
    }
  }
  return fetchDirectTuliprox(id, ext, headers, signal);
}
function issueStreamToken(id, mode, ext) {
  const expires = Math.floor(Date.now() / 1000) + STREAM_TICKET_TTL_SECONDS;
  const payload = Buffer.from([id, mode, ext, String(expires)].join('|')).toString('base64url');
  const signature = createHmac('sha256', STREAM_SIGNING_SECRET).update(payload).digest('base64url');
  return { token: payload + '.' + signature, expiresAt: new Date(expires * 1000).toISOString() };
}
function verifyStreamToken(req, id, mode, ext) {
  const token = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = createHmac('sha256', STREAM_SIGNING_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(signature); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const [tokenId, tokenMode, tokenExt, tokenExpiry] = Buffer.from(payload, 'base64url').toString().split('|');
    const expiry = Number(tokenExpiry), nowSeconds = Math.floor(Date.now() / 1000);
    return tokenId === id && tokenMode === mode && tokenExt === ext && Number.isFinite(expiry) && expiry > nowSeconds && expiry <= nowSeconds + STREAM_TICKET_TTL_SECONDS + 60;
  } catch { return false; }
}
async function stream(req, res, id, ext) {
  if (!credentialsReady()) return send(res, 503, { error: 'Tuliprox output credentials are not configured on this service.' });
  const mode = ext === 'm3u8' ? 'hls' : 'mpegts';
  if (!verifyStreamToken(req, id, mode, ext)) return send(res, 403, { error: 'stream_ticket_invalid_or_expired' });
  const headers = {};
  if (req.headers.range) headers.range = req.headers.range;
  if (req.headers['user-agent']) headers['user-agent'] = req.headers['user-agent'];
  const controller = new AbortController();
  let bodyStream;
  try {
    const upstream = await fetchLiveStream(id, ext, headers, controller.signal);
    if (!upstream.ok) {
      let detail = '';
      try { detail = safeText((await upstream.text()).slice(0, 800), 500); } catch {}
      streamTelemetry.requests += 1;
      streamTelemetry.lastStatus = upstream.status;
      return send(res, upstream.status, { error: 'upstream_stream_rejected', detail });
    }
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
    streamTelemetry.lastStatus = upstream.status;
    let streamFinished = false;
    const telemetryId = nextStreamTelemetryId++;
    const streamState = { startedAt: Date.now(), bytes: 0, sampleBytes: 0, sampleStartedAt: Date.now(), currentKBps: 0, lastByteAt: null };
    activeStreamStates.set(telemetryId, streamState);
    updateStreamRates();
    const finishStream = status => {
      if (streamFinished) return;
      streamFinished = true;
      activeStreamStates.delete(telemetryId);
      streamTelemetry.lastStreamEnd = status;
      updateStreamRates();
    };
    bodyStream.on('data', chunk => {
      const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      const stamp = Date.now();
      streamTelemetry.totalBytes += size;
      streamState.bytes += size;
      streamState.sampleBytes += size;
      streamState.lastByteAt = new Date(stamp).toISOString();
      const elapsed = stamp - streamState.sampleStartedAt;
      if (elapsed >= 1000) {
        streamState.currentKBps = streamState.sampleBytes / 1024 / (elapsed / 1000);
        streamState.sampleBytes = 0;
        streamState.sampleStartedAt = stamp;
        streamTelemetry.lastSampleAt = new Date(stamp).toISOString();
        updateStreamRates();
      }
    });
    bodyStream.on('end', () => finishStream('upstream-ended'));
    bodyStream.on('close', () => {
      if (!streamFinished && !res.writableEnded) finishStream('body-closed');
    });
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
    if (!res.headersSent) send(res, 502, { error: 'Tuliprox stream proxy failed', detail: safeText(error.message) });
    else if (!res.destroyed) res.destroy(error);
  }
}


async function probeStreamEndpoint(label, target) {
  const started = Date.now();
  let reader;
  try {
    const response = await fetch(target, {
      method: 'GET',
      headers: { accept: '*/*', 'user-agent': 'JOKSTREAM-Player-Lab-Diagnostic/1.0' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000)
    });
    const contentType = response.headers.get('content-type') || '';
    let firstChunkBytes = 0;
    let detail = '';
    if (response.body) {
      reader = response.body.getReader();
      const first = await reader.read();
      if (!first.done && first.value) {
        firstChunkBytes = first.value.byteLength;
        if (!response.ok && /json|text|xml/i.test(contentType)) {
          detail = safeText(new TextDecoder().decode(first.value.slice(0, 512)).replace(/[\r\n\t]+/g, ' '), 300);
        }
      }
    }
    const status = response.status;
    let classification;
    if (status >= 200 && status < 300) classification = firstChunkBytes > 0 ? 'STREAM_DATA_RECEIVED' : 'EMPTY_STREAM';
    else if (status === 400) classification = 'HTTP_400_BAD_REQUEST';
    else if (status === 401 || status === 403) classification = 'HTTP_ACCESS_DENIED';
    else if (status === 404) classification = 'HTTP_NOT_FOUND';
    else if (status >= 500) classification = 'UPSTREAM_OR_GATEWAY_5XX';
    else classification = 'HTTP_' + status;
    return { path: label, status, ok: response.ok, classification, elapsedMs: Date.now() - started, contentType, firstChunkBytes, detail: detail || undefined };
  } catch (error) {
    const message = safeText(error?.message || error, 240);
    return {
      path: label, status: 0, ok: false,
      classification: /timeout|abort/i.test(message) ? 'PROBE_TIMEOUT' : 'FETCH_FAILED',
      elapsedMs: Date.now() - started, error: message
    };
  } finally {
    try { await reader?.cancel(); } catch {}
  }
}

async function diagnoseStream(id) {
  if (!credentialsReady()) throw new Error('Tuliprox output credentials are not configured on this service.');
  const directUrl = new URL('/live/' + encodeURIComponent(USER) + '/' + encodeURIComponent(PASS) + '/' + id + '.ts', UPSTREAM);
  const workerUrl = new URL('/stream/live/' + id + '.ts', EDGE_ENGINE);
  const [directTuliprox, cloudflareWorker] = await Promise.all([
    probeStreamEndpoint('direct-tuliprox', directUrl),
    probeStreamEndpoint('cloudflare-worker', workerUrl)
  ]);
  let comparison = 'INCONCLUSIVE';
  if (directTuliprox.firstChunkBytes > 0 && cloudflareWorker.firstChunkBytes > 0) comparison = 'BOTH_PATHS_RETURN_STREAM_DATA';
  else if (directTuliprox.firstChunkBytes > 0 && cloudflareWorker.status >= 400) comparison = 'WORKER_PATH_FAILED_BUT_DIRECT_TULIPROX_WORKS';
  else if (directTuliprox.status >= 400 && cloudflareWorker.status >= 400) comparison = 'BOTH_PATHS_REJECTED_CHECK_TULIPROX_OR_CHANNEL_SOURCE';
  else if (directTuliprox.status >= 400 && cloudflareWorker.firstChunkBytes > 0) comparison = 'WORKER_WORKS_DIRECT_PROBE_DIFFERS';
  else if (directTuliprox.firstChunkBytes === 0 && cloudflareWorker.firstChunkBytes === 0) comparison = 'NO_STREAM_BYTES_CONFIRMED';
  return {
    checkedAt: new Date().toISOString(),
    channelId: id,
    activePlaybackPath: EDGE_STREAM_PROXY ? 'browser → same-origin Render → Cloudflare Worker with direct Tuliprox fallback' : 'browser → same-origin Render → Tuliprox',
    browserCorsAppliesToStreamHop: false,
    note: 'The browser requests the same-origin Render /stream route. Render then fetches the Worker/Tuliprox server-to-server, where browser CORS enforcement does not apply.',
    comparison,
    directTuliprox,
    cloudflareWorker
  };
}



async function cleanupHlsSession(session) {
  if (!session || session.cleaned) return;
  session.cleaned = true;
  if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
  try { session.controller.abort(); } catch {}
  try { session.input?.destroy(); } catch {}
  try { session.ffmpeg?.kill('SIGTERM'); } catch {}
  await new Promise(resolve => setTimeout(resolve, 250));
  try { session.ffmpeg?.kill('SIGKILL'); } catch {}
  HLS_SESSIONS.delete(session.key);
  try { await fs.promises.rm(session.dir, { recursive: true, force: true }); } catch {}
}
function touchHlsSession(session) {
  session.lastAccess = Date.now();
  if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
  session.cleanupTimer = setTimeout(() => {
    if (Date.now() - session.lastAccess >= 45000) void cleanupHlsSession(session);
  }, 46000);
}
async function startHlsSession(id, ext) {
  if (!credentialsReady()) throw Object.assign(new Error('Tuliprox credentials are not configured'), { status: 503 });
  if (!fs.existsSync(FFMPEG_BIN)) throw Object.assign(new Error('System FFmpeg is unavailable'), { status: 503 });
  const key = id + ':' + ext, existing = HLS_SESSIONS.get(key);
  if (existing && !existing.cleaned && !existing.ended) { touchHlsSession(existing); return existing; }
  if (existing && !existing.cleaned) await cleanupHlsSession(existing);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jokstream-hls-'));
  const playlistPath = path.join(dir, 'index.m3u8'), controller = new AbortController();
  const upstream = await fetchDirectTuliprox(id, ext, { accept: '*/*' }, controller.signal).catch(async error => {
    await fs.promises.rm(dir, { recursive: true, force: true }); throw error;
  });
  if (!upstream.ok || !upstream.body) {
    const status = upstream.status || 502;
    try { await upstream.body?.cancel(); } catch {}
    await fs.promises.rm(dir, { recursive: true, force: true });
    throw Object.assign(new Error('Tuliprox HLS input returned HTTP ' + status), { status });
  }
  const ffmpeg = spawn(FFMPEG_BIN, [
    '-hide_banner', '-loglevel', 'warning', '-analyzeduration', '5000000', '-probesize', '5000000',
    '-fflags', '+genpts+discardcorrupt', '-i', 'pipe:0',
    '-map', '0:v:0?', '-map', '0:a:0?',
    '-c:v', process.env.HLS_VIDEO_CODEC === 'libx264' ? 'libx264' : 'copy',
    ...(process.env.HLS_VIDEO_CODEC === 'libx264' ? ['-preset','veryfast','-tune','zerolatency','-profile:v','baseline','-level','3.1','-pix_fmt','yuv420p','-crf','25'] : []),
    '-c:a', process.env.HLS_AUDIO_CODEC === 'aac' ? 'aac' : 'copy', ...(process.env.HLS_AUDIO_CODEC === 'aac' ? ['-profile:a','aac_low','-b:a','128k','-ac','2','-ar','48000'] : []),
    '-max_interleave_delta', '0', '-f', 'hls', '-hls_time', String(HLS_SEGMENT_SECONDS),
    '-hls_list_size', '8', '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments',
    '-hls_segment_filename', path.join(dir, 'seg-%06d.ts'), playlistPath
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  const session = {
    key, id, ext, dir, playlistPath, controller, ffmpeg,
    input: Readable.fromWeb(upstream.body), startedAt: Date.now(), lastAccess: Date.now(),
    stderr: '', ended: false, failed: null, cleaned: false
  };
  HLS_SESSIONS.set(key, session);
  session.input.on('error', error => { session.failed = error.message; });
  ffmpeg.stdin.on('error', error => { if (!session.cleaned) session.failed = error.message; });
  ffmpeg.stderr.on('data', chunk => { session.stderr = (session.stderr + String(chunk || '')).slice(-1800); });
  ffmpeg.on('error', error => { session.failed = error.message; });
  ffmpeg.on('exit', code => {
    session.ended = true; session.exitCode = code;
    if (code !== 0 && !session.cleaned) console.warn('HLS_TRANSCODE_EXIT:', JSON.stringify({ channel: id, code, detail: safeText(session.stderr.slice(-500), 500) }));
    setTimeout(() => { if (!session.cleaned) void cleanupHlsSession(session); }, 5000);
  });
  session.input.pipe(ffmpeg.stdin);
  touchHlsSession(session);
  return session;
}
async function getOrStartHlsSession(id, ext) {
  const key = id + ':' + ext;
  const active = HLS_SESSIONS.get(key);
  if (active && !active.cleaned && !active.ended) { touchHlsSession(active); return active; }
  if (HLS_STARTING.has(key)) return HLS_STARTING.get(key);
  if (HLS_SESSIONS.size + HLS_STARTING.size >= MAX_HLS_SESSIONS) throw Object.assign(new Error('HLS transcoder capacity is busy; try again shortly'), { status: 503 });
  const request = startHlsSession(id, ext);
  HLS_STARTING.set(key, request);
  try { return await request; }
  finally { if (HLS_STARTING.get(key) === request) HLS_STARTING.delete(key); }
}
async function waitForHlsReady(session, timeoutMs = 18000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (session.failed) throw Object.assign(new Error('FFmpeg HLS failed: ' + session.failed + ' ' + session.stderr.slice(-400)), { status: 502 });
    try {
      const names = await fs.promises.readdir(session.dir);
      if (names.includes('index.m3u8') && names.some(name => /^seg-[0-9]{6}\.ts$/.test(name))) return;
    } catch {}
    if (session.ended) throw Object.assign(new Error('FFmpeg ended before producing HLS segments: ' + session.stderr.slice(-400)), { status: 502 });
    await sleep(250);
  }
  throw Object.assign(new Error('HLS conversion startup timed out'), { status: 504 });
}
async function streamHls(req, res, id, fileName, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method_not_allowed' });
  const ext = String(url.searchParams.get('ext') || 'ts').toLowerCase();
  if (!['ts','m3u8','mp4'].includes(ext) || !verifyStreamToken(req, id, 'hls-aac', ext)) return send(res, 403, { error: 'stream_ticket_invalid_or_expired' });
  const key = id + ':' + ext;
  let session = HLS_SESSIONS.get(key);
  try {
    if (fileName === 'index.m3u8') {
      if (!session || session.cleaned || session.ended) session = await getOrStartHlsSession(id, ext);
      await waitForHlsReady(session); touchHlsSession(session);
      const manifest = await fs.promises.readFile(session.playlistPath, 'utf8');
      const token = url.searchParams.get('token') || '';
      const rewritten = manifest.split(/\r?\n/).map(line => {
        const value = line.trim();
        if (!value || value.startsWith('#')) return line;
        const segment = path.basename(value);
        if (!/^seg-[0-9]{6}\.ts$/.test(segment)) return line;
        return '/stream-hls/' + id + '/' + segment + '?ext=' + ext + '&token=' + encodeURIComponent(token);
      }).join('\n');
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' });
      return res.end(rewritten);
    }
    if (!/^seg-[0-9]{6}\.ts$/.test(fileName)) return send(res, 404, { error: 'segment_not_found' });
    if (!session || session.cleaned) return send(res, 404, { error: 'hls_session_expired' });
    const file = path.join(session.dir, fileName);
    let stat; try { stat = await fs.promises.stat(file); } catch { return send(res, 404, { error: 'segment_not_ready' }); }
    touchHlsSession(session);
    res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': stat.size, 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'accept-ranges': 'none', 'x-content-type-options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    const source = fs.createReadStream(file);
    source.on('error', error => { if (!res.destroyed) res.destroy(error); });
    source.pipe(res);
  } catch (error) {
    const status = Number(error?.status) || 502;
    if (!res.headersSent) send(res, status, { error: 'hls_transcode_failed', detail: safeText(error?.message || error, 500) });
    if (session && !session.cleaned && (status === 502 || status === 504)) void cleanupHlsSession(session);
  }
}

async function streamAac(req, res, id, ext) {
  if (!credentialsReady()) return send(res, 503, { error: 'Tuliprox output credentials are not configured on this service.' });
  if (!verifyStreamToken(req, id, 'aac-transcode', ext)) return send(res, 403, { error: 'stream_ticket_invalid_or_expired' });
  if (!fs.existsSync(FFMPEG_BIN)) return send(res, 503, { error: 'System FFmpeg is unavailable on this instance.', binary: FFMPEG_BIN });
  if (activeAacTranscodes >= MAX_AAC_TRANSCODES) {
    return send(res, 503, { error: 'AAC test capacity is busy. Stop the other AAC test first.' });
  }

  const controller = new AbortController();
  let input;
  let ffmpeg;
  let finished = false;
  let counted = false;
  let outputBytes = 0;
  let stderrText = '';
  let responseStarted = false;
  let startupTimer;
  const transcodeStartedAt = Date.now();
  const finish = () => {
    if (finished) return;
    finished = true;
    if (startupTimer) clearTimeout(startupTimer);
    if (counted) activeAacTranscodes = Math.max(0, activeAacTranscodes - 1);
  };
  const failBeforeOutput = (status, error, detail = '') => {
    finish();
    controller.abort();
    input?.destroy();
    try { ffmpeg?.kill('SIGKILL'); } catch {}
    console.error('AAC_TRANSCODE_FAILED:', JSON.stringify({ channel: id, status, error, detail: safeText((detail || stderrText).slice(-1200), 1200) }));
    if (!res.headersSent && !res.destroyed) send(res, status, { error, detail: safeText((detail || stderrText).slice(-1200), 1200) });
    else if (!res.destroyed) res.destroy(new Error(error));
  };

  try {
    const upstream = await fetchDirectTuliprox(id, ext, req.headers['user-agent'] ? { 'user-agent': req.headers['user-agent'] } : {}, controller.signal);
    if (!upstream.ok || !upstream.body) {
      const status = upstream.status || 502;
      try { await upstream.body?.cancel(); } catch {}
      return send(res, status, { error: 'Tuliprox AAC input failed', upstreamStatus: status });
    }

    ffmpeg = spawn(FFMPEG_BIN, [
      '-hide_banner', '-loglevel', 'warning',
      '-analyzeduration', '5000000', '-probesize', '5000000',
      '-fflags', '+genpts+discardcorrupt',
      '-i', 'pipe:0',
      '-map', '0:v:0?', '-map', '0:a:0?',
      '-c:v', 'copy',
      '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '128k', '-ac', '2', '-ar', '48000',
      '-max_interleave_delta', '0',
      '-mpegts_flags', '+resend_headers+initial_discontinuity',
      '-muxdelay', '0', '-muxpreload', '0', '-flush_packets', '1',
      '-f', 'mpegts', 'pipe:1'
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    activeAacTranscodes += 1;
    counted = true;

    input = Readable.fromWeb(upstream.body);
    input.on('error', error => {
      if (!finished && !res.destroyed) {
        console.error('AAC_TRANSCODE_INPUT_ERROR:', error.message);
        if (!responseStarted) failBeforeOutput(502, 'Tuliprox AAC input stream failed', error.message);
        else res.destroy(error);
      }
    });
    ffmpeg.stdin.on('error', error => {
      if (!finished) console.warn('AAC_TRANSCODE_STDIN:', error.message);
    });
    ffmpeg.stderr.on('data', chunk => {
      stderrText = (stderrText + String(chunk || '')).slice(-4000);
      const message = String(chunk || '').trim();
      if (message) console.warn('AAC_TRANSCODE_FFMPEG:', message.slice(0, 500));
    });
    ffmpeg.on('error', error => {
      if (!responseStarted) failBeforeOutput(502, 'AAC transcoder failed to start', error.message);
      else {
        finish();
        if (!res.destroyed) res.destroy(error);
      }
    });
    ffmpeg.on('close', (code, signal) => {
      if (!responseStarted) {
        failBeforeOutput(502, 'AAC transcoder produced no playable output', 'exit=' + code + ' signal=' + signal + ' · ' + stderrText);
      } else {
        finish();
        console.log('AAC_TRANSCODE_ENDED:', JSON.stringify({ channel: id, code, signal, outputBytes, durationMs: Date.now() - transcodeStartedAt }));
        if (!res.destroyed && !res.writableEnded) {
          if (code === 0) res.end();
          else res.destroy(new Error('AAC transcoder exited with code ' + code));
        }
      }
    });

    // Do not tell the browser this is a valid MPEG-TS stream until FFmpeg
    // has actually emitted its first transport-stream bytes.
    const firstChunk = await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(startupTimer);
        ffmpeg.stdout.off('data', onData);
        ffmpeg.off('error', onError);
        ffmpeg.off('close', onClose);
      };
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const onData = chunk => settle(resolve, chunk);
      const onError = error => settle(reject, error);
      const onClose = (code, signal) => settle(reject, new Error('FFmpeg exited before first output · code=' + code + ' signal=' + signal + ' · ' + stderrText));
      startupTimer = setTimeout(() => settle(reject, new Error('FFmpeg produced no output within 18 seconds · ' + stderrText)), 18000);
      ffmpeg.stdout.once('data', onData);
      ffmpeg.once('error', onError);
      ffmpeg.once('close', onClose);
      input.pipe(ffmpeg.stdin);
    }).catch(error => {
      failBeforeOutput(502, 'AAC conversion did not produce a valid stream', error.message);
      return null;
    });
    if (!firstChunk || res.destroyed || finished) return;

    responseStarted = true;
    res.writeHead(200, {
      'content-type': 'video/mp2t',
      'cache-control': 'no-store',
      'x-jokstream-audio': 'aac-transcoded',
      'x-jokstream-audio-codec': 'aac'
    });
    outputBytes += firstChunk.length;
    res.write(firstChunk);
    ffmpeg.stdout.on('data', chunk => { outputBytes += chunk.length; });
    ffmpeg.stdout.pipe(res);

    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
        input?.destroy();
        try { ffmpeg?.kill('SIGKILL'); } catch {}
      }
      finish();
    });
    res.on('finish', finish);
  } catch (error) {
    failBeforeOutput(502, 'AAC stream proxy failed', error?.message || String(error));
  }
}
const mime = { '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.html':'text/html; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.woff2':'font/woff2' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/admin' || url.pathname === '/admin/') {
    if (!adminAuthorized(req, res)) return;
    return fs.readFile(path.join(DIST, 'admin.html'), (error, data) => {
      if (error) return send(res, 503, 'Private monitor page is not built yet', 'text/plain; charset=utf-8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' });
      res.end(data);
    });
  }
  if (url.pathname === '/api/admin/metrics') {
    if (!adminAuthorized(req, res)) return;
    const now = Date.now();
    for (const [id, item] of clientTelemetry) if (now - item.at > 30000) clientTelemetry.delete(id);
    const viewers = [...viewerRooms.entries()].map(([channelId, sockets]) => ({ channelId, viewers: sockets.size })).filter(x => x.viewers > 0);
    const clients = [...clientTelemetry.values()];
    const freshClients = clients.filter(x => now - x.at <= 15000);
    return send(res, 200, {
      service: 'ZEST PRIVATE MONITOR', checkedAt: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()), memory: process.memoryUsage(),
      node: process.version, platform: process.platform,
      providerConfigured: credentialsReady(), ffmpegAvailable: fs.existsSync(FFMPEG_BIN),
      originRouting: { strategy: BACKUP_UPSTREAMS.length ? 'primary-plus-backups' : 'single-origin', configuredBackups: BACKUP_UPSTREAMS.length, note: 'DNS steering is not active; independent healthy origins and a Cloudflare-managed domain are required.' },
      viewers: { total: viewers.reduce((sum, x) => sum + x.viewers, 0), channels: viewers },
      p2p: {
        clients: freshClients.filter(x => x.p2pEnabled).length,
        peers: freshClients.reduce((sum, x) => sum + (Number(x.p2pPeers) || 0), 0),
        downloadedBytes: freshClients.reduce((sum, x) => sum + (Number(x.p2pDownBytes) || 0), 0),
        uploadedBytes: freshClients.reduce((sum, x) => sum + (Number(x.p2pUpBytes) || 0), 0),
        telemetryClients: freshClients.length
      },
      playback: {
        clients: freshClients.map(x => ({ channelId: x.channelId, mode: x.mode, status: x.status, p2pEnabled: x.p2pEnabled, p2pPeers: x.p2pPeers, readyState: x.readyState, paused: x.paused, bufferSeconds: x.bufferSeconds, lastSeen: new Date(x.at).toISOString() })),
        activeProxyStreams: activeStreamStates.size, activeHlsSessions: HLS_SESSIONS.size, activeAacTranscodes,
        streamTelemetry: { ...streamTelemetry, activeStreams: activeStreamStates.size, currentKBps: Number(streamTelemetry.currentKBps.toFixed(1)) }
      },
      chat: { connectedSockets: [...viewerRooms.values()].reduce((sum, room) => sum + room.size, 0), activeChannels: viewers.length, totalMessagesSinceRestart: totalChatMessages },
      catalogue: Object.fromEntries(Object.entries(catalogStats).map(([key, stats]) => [key, { ...stats, cached: Boolean(catalogCache.get(key)), inFlight: catalogInflight.has(key) }])),
      hls: { available: fs.existsSync(FFMPEG_BIN), active: HLS_SESSIONS.size, limit: MAX_HLS_SESSIONS, maxAacTranscodes: MAX_AAC_TRANSCODES },
      sampledAt: new Date().toISOString()
    });
  }
  if (url.pathname === '/api/telemetry' && req.method === 'POST') {
    let raw = '';
    try {
      for await (const chunk of req) { raw += chunk; if (raw.length > 5000) return send(res, 413, { error: 'payload_too_large' }); }
      const input = JSON.parse(raw || '{}');
      const id = String(input.clientId || '');
      if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id)) return send(res, 400, { error: 'invalid_client_id' });
      clientTelemetry.set(id, {
        at: Date.now(), channelId: String(input.channelId || '').slice(0, 32),
        mode: String(input.mode || '').slice(0, 20), status: String(input.status || '').slice(0, 100),
        p2pEnabled: Boolean(input.p2pEnabled), p2pPeers: Math.max(0, Math.min(20, Number(input.p2pPeers) || 0)),
        p2pDownBytes: Math.max(0, Number(input.p2pDownBytes) || 0), p2pUpBytes: Math.max(0, Number(input.p2pUpBytes) || 0),
        readyState: Math.max(0, Math.min(4, Number(input.readyState) || 0)), paused: Boolean(input.paused),
        bufferSeconds: Math.max(0, Math.min(3600, Number(input.bufferSeconds) || 0))
      });
      return send(res, 202, { ok: true });
    } catch { return send(res, 400, { error: 'invalid_telemetry_payload' }); }
  }
  if (url.pathname === '/health' || url.pathname === '/healthcheck') {
    return send(res, 200, { service: 'ZEST LIVE', status: 'ok', providerConfigured: credentialsReady(), catalogueSource: 'tuliprox-direct', streamProxy: EDGE_STREAM_PROXY ? 'cloudflare-with-direct-fallback' : 'direct' });
  }
  const ticketMatch = url.pathname.match(/^\/api\/stream-ticket\/([0-9]{1,12})$/);
  if (ticketMatch) {
    if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' });
    const id = ticketMatch[1], mode = url.searchParams.get('mode') || 'mpegts';
    const requestedExt = String(url.searchParams.get('ext') || 'ts').toLowerCase().replace(/^\./, '');
    if (!['mpegts','hls','aac-transcode','hls-aac'].includes(mode)) return send(res, 400, { error: 'unsupported_stream_mode' });
    const ext = mode === 'hls' ? 'm3u8' : (['ts','m3u8','mp4'].includes(requestedExt) ? requestedExt : 'ts');
    const resolvedMode = mode === 'mpegts' && ext === 'm3u8' ? 'hls' : mode;
    const { token, expiresAt } = issueStreamToken(id, resolvedMode, ext), encoded = encodeURIComponent(token);
    const streamUrl = resolvedMode === 'hls-aac'
      ? '/stream-hls/' + id + '/index.m3u8?ext=' + ext + '&token=' + encoded
      : resolvedMode === 'aac-transcode'
        ? '/stream-aac/' + id + '.' + ext + '?token=' + encoded
        : resolvedMode === 'hls'
          ? '/stream/' + id + '.m3u8?token=' + encoded
          : '/stream/' + id + '.' + ext + '?token=' + encoded;
    return send(res, 200, { url: streamUrl, mode: resolvedMode, expiresAt });
  }
  if (url.pathname === '/api/edge-diagnostics') {
    const paths = ['/health', '/api/v1/live/categories', '/api/v1/live/items?page=1&limit=10'];
    const checks = await Promise.all(paths.map(async pathname => {
      try {
        const response = await fetch(EDGE_ENGINE + pathname, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(12000)
        });
        const raw = await response.text();
        let body;
        try { body = JSON.parse(raw); } catch { body = { raw: raw.slice(0, 300) }; }
        return { path: pathname, status: response.status, ok: response.ok, body };
      } catch (error) {
        return { path: pathname, status: 0, ok: false, error: String(error?.message || error).slice(0, 240) };
      }
    }));
    const health = checks[0]?.body || {};
    const categories = checks[1]?.body || {};
    const items = checks[2]?.body || {};
    const diagnosis = checks.every(x => x.status > 0 && x.status < 500)
      ? (checks[1].status === 503 || categories.error === 'catalogue_sync_pending' || items.error === 'catalogue_sync_pending'
          ? 'WORKER_REACHABLE_D1_SYNC_PENDING'
          : checks[1].ok && checks[2].ok
            ? 'WORKER_AND_D1_API_RESPONDING'
            : 'WORKER_REACHABLE_BUT_API_ERROR')
      : 'WORKER_CONNECTION_FAILED';
    return send(res, 200, {
      service: 'ZEST LIVE → Cloudflare Engine diagnostic',
      checkedAt: new Date().toISOString(),
      diagnosis,
      workerHealth: {
        httpStatus: checks[0].status,
        ok: health.ok ?? null,
        service: health.service ?? null,
        upstreamConfigured: health.upstream_configured ?? null,
        storage: health.storage ?? null,
        catalogues: health.catalogues ?? null
      },
      categories: {
        httpStatus: checks[1].status,
        ok: categories.ok ?? null,
        error: categories.error ?? null,
        count: Array.isArray(categories.data) ? categories.data.length : null
      },
      items: {
        httpStatus: checks[2].status,
        ok: items.ok ?? null,
        error: items.error ?? null,
        total: Number.isFinite(items.total) ? items.total : null,
        returned: Array.isArray(items.items) ? items.items.length : null
      },
      checks
    });
  }

  const streamDiagnosticMatch = url.pathname.match(/^\/api\/stream-diagnostic\/([0-9]{1,12})$/);
  if (streamDiagnosticMatch) {
    if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' });
    try {
      const result = await diagnoseStream(streamDiagnosticMatch[1]);
      return send(res, 200, result);
    } catch (error) {
      return send(res, 503, { error: 'stream_diagnostic_unavailable', detail: safeText(error?.message || error, 240) });
    }
  }
  if (url.pathname === '/api/live/catalog') return catalogPage(res, url);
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
      service: 'ZEST LIVE',
      catalogueCache: cache,
      streamTelemetry: {
        ...streamTelemetry,
        activeStreams: activeStreamStates.size,
        currentKBps: sampleFresh ? Number(streamTelemetry.currentKBps.toFixed(1)) : 0,
        activeStreamDetails: [...activeStreamStates.entries()].map(([id, state]) => ({
          id,
          ageSeconds: Math.max(0, Math.round((Date.now() - state.startedAt) / 1000)),
          bytes: state.bytes,
          lastByteAt: state.lastByteAt
        }))
      },
      liveStreamBytesCached: false,
      catalogueSource: 'tuliprox-direct',
      rawStreamSource: EDGE_STREAM_PROXY ? 'cloudflare-worker-with-direct-fallback' : 'tuliprox-direct',
      aacTranscoder: { available: fs.existsSync(FFMPEG_BIN), binary: FFMPEG_BIN, active: activeAacTranscodes, limit: MAX_AAC_TRANSCODES, mode: 'system-ffmpeg-video-copy+audio-aac', startupValidation: true },
      hlsTranscoder: { available: fs.existsSync(FFMPEG_BIN), active: HLS_SESSIONS.size, limit: MAX_HLS_SESSIONS, segmentSeconds: HLS_SEGMENT_SECONDS, videoMode: process.env.HLS_VIDEO_CODEC === 'libx264' ? 'h264-transcode' : 'video-copy', storage: 'temporary-rolling-segments-only' },
      p2pEnabled: true, webSocketPresence: true
    });
  }
  const hlsMatch = url.pathname.match(/^\/stream-hls\/([0-9]+)\/(index\.m3u8|seg-[0-9]{6}\.ts)$/);
  if (hlsMatch) return streamHls(req, res, hlsMatch[1], hlsMatch[2], url);
  const aacMatch = url.pathname.match(/^\/stream-aac\/([0-9]+)\.([a-zA-Z0-9]{2,8})$/);
  if (aacMatch) return streamAac(req, res, aacMatch[1], aacMatch[2].toLowerCase());
  const match = url.pathname.match(/^\/stream\/([0-9]+)\.([a-zA-Z0-9]{2,8})$/);
  if (match) return stream(req, res, match[1], match[2].toLowerCase());

  const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(DIST, relative);
  if (!file.startsWith(DIST + path.sep) && file !== path.join(DIST, 'index.html')) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (error, data) => {
    if (error) {
      fs.readFile(path.join(DIST, 'index.html'), (fallbackError, html) => {
        if (fallbackError) return send(res, 503, 'ZEST LIVE build is not ready', 'text/plain');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      });
      return;
    }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const viewerRooms = new Map();
const chatRooms = new Map();
let totalChatMessages = 0;
const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
function chatRoom(channelId) {
  if (!chatRooms.has(channelId)) chatRooms.set(channelId, []);
  const room = chatRooms.get(channelId), cutoff = Date.now() - CHAT_TTL_MS;
  const fresh = room.filter(message => Date.parse(message.createdAt) >= cutoff).slice(-100);
  chatRooms.set(channelId, fresh);
  return fresh;
}
function broadcastPresence(channelId) {
  const room = viewerRooms.get(channelId), count = room ? room.size : 0;
  if (!count) viewerRooms.delete(channelId);
  const payload = JSON.stringify({ type: 'presence', channelId, viewers: count });
  for (const client of room || []) if (client.readyState === WebSocket.OPEN) client.send(payload);
}
function broadcastChat(channelId, message) {
  const payload = JSON.stringify({ type: 'chat', message });
  for (const client of viewerRooms.get(channelId) || []) if (client.readyState === WebSocket.OPEN) client.send(payload);
}
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost'), channelId = url.searchParams.get('channel') || '';
  if (url.pathname !== '/ws' || !/^[0-9]{1,12}$/.test(channelId)) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, client => wss.emit('connection', client, req, channelId));
});
wss.on('connection', (client, req, channelId) => {
  client.channelId = channelId;
  client.lastChatAt = 0;
  if (!viewerRooms.has(channelId)) viewerRooms.set(channelId, new Set());
  viewerRooms.get(channelId).add(client);
  client.send(JSON.stringify({ type: 'history', messages: chatRoom(channelId) }));
  broadcastPresence(channelId);
  client.on('message', raw => {
    const text = String(raw);
    if (text === 'ping') { client.send(JSON.stringify({ type: 'pong', at: Date.now() })); return; }
    if (text.length > 1200) { client.send(JSON.stringify({ type: 'error', message: 'Message is too long.' })); return; }
    let input;
    try { input = JSON.parse(text); } catch { return; }
    if (input?.type !== 'chat') return;
    const nickname = String(input.nickname || '').replace(/[<>\r\n]/g, '').trim().slice(0, 24);
    const body = String(input.body || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, 400);
    if (nickname.length < 2 || !body) { client.send(JSON.stringify({ type: 'error', message: 'Enter a nickname and a message.' })); return; }
    if (Date.now() - client.lastChatAt < 1200) { client.send(JSON.stringify({ type: 'error', message: 'Please wait before sending another message.' })); return; }
    client.lastChatAt = Date.now();
    totalChatMessages += 1;
    const message = { id: randomBytes(8).toString('hex'), nickname, body, createdAt: new Date().toISOString() };
    const history = chatRoom(channelId); history.push(message);
    chatRooms.set(channelId, history.slice(-100));
    broadcastChat(channelId, message);
  });
  client.on('close', () => { const room = viewerRooms.get(channelId); room?.delete(client); broadcastPresence(channelId); });
});
setInterval(() => {
  const now = Date.now();
  for (const [id, item] of clientTelemetry) if (now - item.at > 30000) clientTelemetry.delete(id);
  const clients = [...clientTelemetry.values()].filter(item => now - item.at <= 15000);
  const channelViewers = [...viewerRooms.entries()].map(([channelId, room]) => ({ channelId, viewers: room.size })).filter(item => item.viewers > 0);
  const p2pClients = clients.filter(item => item.p2pEnabled);
  console.log('ZEST_MONITOR_SNAPSHOT ' + JSON.stringify({
    at: new Date().toISOString(),
    viewers: channelViewers.reduce((sum, item) => sum + item.viewers, 0),
    channels: channelViewers,
    telemetryClients: clients.length,
    p2pClients: p2pClients.length,
    p2pPeers: p2pClients.reduce((sum, item) => sum + item.p2pPeers, 0),
    p2pDownBytes: p2pClients.reduce((sum, item) => sum + item.p2pDownBytes, 0),
    p2pUpBytes: p2pClients.reduce((sum, item) => sum + item.p2pUpBytes, 0),
    activeProxyStreams: activeStreamStates.size,
    activeHlsSessions: HLS_SESSIONS.size,
    activeAacTranscodes,
    streamKBps: Number(streamTelemetry.currentKBps.toFixed(1)),
    chatMessagesSinceRestart: totalChatMessages,
    rssBytes: process.memoryUsage().rss,
    uptimeSeconds: Math.round(process.uptime())
  }));
}, 30000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log('ZEST LIVE listening on ' + PORT);
  console.log('Tuliprox provider configured: ' + credentialsReady());
  console.log('FFmpeg available: ' + fs.existsSync(FFMPEG_BIN));
  console.log('Stream proxy: ' + (EDGE_STREAM_PROXY ? 'Cloudflare with direct fallback' : 'direct Tuliprox'));
});
