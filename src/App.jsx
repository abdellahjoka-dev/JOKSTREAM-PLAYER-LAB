import React, { useEffect, useMemo, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import Hls from 'hls.js';
import { HlsJsP2PEngine } from 'p2p-media-loader-hlsjs';
import './Lab.css';

const EDGE = ''; // Same-origin proxy; gateway credentials stay server-side.
const PAGE_SIZE = 80;

const apiInflight = new Map();
async function api(path) {
  if (apiInflight.has(path)) return apiInflight.get(path);
  const request = (async () => {
    const response = await fetch(EDGE + path, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Gateway HTTP ' + response.status);
    return response.json();
  })();
  apiInflight.set(path, request);
  try { return await request; }
  finally { if (apiInflight.get(path) === request) apiInflight.delete(path); }
}

const CATALOG_DB = 'jokstream-player-lab-cache';
const CATALOG_STORE = 'catalog';
function openCatalogDb() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  return new Promise(resolve => {
    const request = indexedDB.open(CATALOG_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(CATALOG_STORE)) request.result.createObjectStore(CATALOG_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}
async function readCatalogCache() {
  const db = await openCatalogDb();
  if (!db) return null;
  return new Promise(resolve => {
    const request = db.transaction(CATALOG_STORE, 'readonly').objectStore(CATALOG_STORE).get('live');
    request.onsuccess = () => { db.close(); resolve(request.result || null); };
    request.onerror = () => { db.close(); resolve(null); };
  });
}
async function writeCatalogCache(value) {
  const db = await openCatalogDb();
  if (!db) return false;
  return new Promise(resolve => {
    const transaction = db.transaction(CATALOG_STORE, 'readwrite');
    transaction.objectStore(CATALOG_STORE).put(value, 'live');
    transaction.oncomplete = () => { db.close(); resolve(true); };
    transaction.onerror = transaction.onabort = () => { db.close(); resolve(false); };
  });
}

// Xtream stream_type describes the media category (usually "live"), not a file extension.
// Only trust container_extension when it is a real extension; otherwise use TS.
function extensionOf(channel, forced = '') {
  if (forced) return forced;
  const candidate = String(channel.container_extension || '').replace(/^\./, '').toLowerCase();
  return /^[a-z0-9]{2,8}$/.test(candidate) ? candidate : 'ts';
}

const now = () => new Date().toLocaleTimeString();
// ISO-BMFF codec mp4a.40.2 is AAC-LC even when the source does not spell out "AAC".
const isAacCodec = codec => /aac|mp4a\.40\.(?:[1-5]|29)/i.test(String(codec || ''));
const emptyMetrics = () => ({
  firstFrame: '—', buffer: '—', currentTime: '—', videoCodec: '—', audioCodec: '—',
  resolution: '—', networkSpeed: '—', decodedFrames: '—', droppedFrames: '—', aacCheck: 'Not tested',
  readyState: '—', duration: 'LIVE', currentSrc: '—', protocol: '—'
});

export default function App() {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const startedAt = useRef(0);
  const generation = useRef(0);
  const selectedRef = useRef(null);
  const modeRef = useRef('idle');
  const sourceRef = useRef('');
  const recoveryTimer = useRef(null);
  const recoveryAttempts = useRef(0);
  const manualStop = useRef(true);
  const firstFrameRecorded = useRef(false);
  const waitingSince = useRef(0);
  const lastProgressAt = useRef(0);
  const lastTimePosition = useRef(-1);
  const catalogRetryTimer = useRef(null);
  const catalogRetryAttempt = useRef(0);
  const recoveryStableTimer = useRef(null);
  const wsRef = useRef(null);
  const p2pPeers = useRef(new Set());
  const [channels, setChannels] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selected, setSelected] = useState(null);
  const [category, setCategory] = useState('all');
  const [channelPage, setChannelPage] = useState(1);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState('idle');
  const [status, setStatus] = useState('Connecting to Provider Gateway…');
  const [loading, setLoading] = useState(true);
  const [logs, setLogs] = useState([]);
  const [metrics, setMetrics] = useState(emptyMetrics);
  const [session, setSession] = useState({ plays: 0, errors: 0, stalls: 0, recoveries: 0, waitingEvents: 0, bufferingSeconds: 0, startedAt: '—' });
  const [lastUpdated, setLastUpdated] = useState('—');
  const [busy, setBusy] = useState(false);
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const [lastStreamDiagnostic, setLastStreamDiagnostic] = useState(null);
  const [liveViewers, setLiveViewers] = useState(0);
  const [p2pEnabled, setP2pEnabled] = useState(false);
  const [p2pUploadAllowed, setP2pUploadAllowed] = useState(() => {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    return Boolean(connection && !connection.saveData && !/2g|3g/i.test(String(connection.effectiveType || '')) && (!Number.isFinite(connection.downlink) || connection.downlink >= 2.5));
  });
  const [p2pStats, setP2pStats] = useState({ peers: 0, httpDownloaded: 0, p2pDownloaded: 0, p2pUploaded: 0 });

  const log = (message, level = 'info') => {
    const entry = { time: now(), message, level };
    setLogs(previous => [entry, ...previous].slice(0, 100));
  };

  function connectPresence(channelId) {
    try { wsRef.current?.close(); } catch {}
    setLiveViewers(0);
    try {
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(scheme + '//' + window.location.host + '/ws?channel=' + encodeURIComponent(String(channelId)));
      wsRef.current = socket;
      socket.onmessage = event => {
        try { const message = JSON.parse(event.data); if (message.type === 'presence' && String(message.channelId) === String(channelId)) setLiveViewers(Number(message.viewers) || 0); } catch {}
      };
      socket.onerror = () => log('WEBSOCKET PRESENCE · connection unavailable; playback continues normally', 'warn');
    } catch (error) { log('WEBSOCKET PRESENCE · ' + (error?.message || error), 'warn'); }
  }

  const stop = (userInitiated = true) => {
    if (userInitiated) manualStop.current = true;
    if (recoveryTimer.current) clearTimeout(recoveryTimer.current);
    recoveryTimer.current = null;
    if (recoveryStableTimer.current) clearTimeout(recoveryStableTimer.current);
    recoveryStableTimer.current = null;
    waitingSince.current = 0;
    lastProgressAt.current = 0;
    lastTimePosition.current = -1;
    generation.current += 1;
    try { wsRef.current?.close(); } catch {}
    wsRef.current = null;
    setLiveViewers(0);
    try { engineRef.current?.destroy(); } catch {}
    engineRef.current = null;
    const video = videoRef.current;
    if (video) {
      try { video.pause(); } catch {}
      video.removeAttribute('src');
      video.load();
    }
  };

  function scheduleRecovery(reason) {
    // Tuliprox can cold-start and rebuild its catalogue; spread retries across that window.
    if (recoveryStableTimer.current) clearTimeout(recoveryStableTimer.current);
    recoveryStableTimer.current = null;
    const retryDelays = [2500, 5000, 8000, 12000, 16000, 20000];
    if (manualStop.current || recoveryTimer.current || !selectedRef.current || recoveryAttempts.current >= retryDelays.length) return;
    const attempt = recoveryAttempts.current + 1;
    recoveryAttempts.current = attempt;
    const wait = retryDelays[attempt - 1];
    const recoveryReason = String(reason);
    const warming = /\b(?:502|503|504)\b|gateway timeout|upstream unavailable|connection reset|econnreset|etimedout/i.test(recoveryReason);
    const rejected = /\b(?:400|401|403|404|405|416)\b/.test(recoveryReason);
    log('AUTO RECOVERY SCHEDULED · attempt ' + attempt + '/' + retryDelays.length + ' in ' + (wait / 1000) + 's · ' + reason, 'warn');
    setStatus(warming
      ? 'Upstream / gateway temporarily unavailable · retry ' + attempt + '/' + retryDelays.length + '…'
      : rejected
        ? 'Source rejected this channel request · retry ' + attempt + '/' + retryDelays.length + '…'
        : 'Connection recovery · attempt ' + attempt + '/' + retryDelays.length + '…');
    recoveryTimer.current = setTimeout(() => {
      recoveryTimer.current = null;
      if (manualStop.current) return;
      const channel = selectedRef.current;
      const retryMode = modeRef.current === 'idle' ? 'mpegts' : modeRef.current;
      if (channel) {
        setSession(previous => ({ ...previous, recoveries: (previous.recoveries || 0) + 1 }));
        play(channel, retryMode, true);
      }
    }, wait);
  }

  useEffect(() => {
    loadCatalog();
    const watchdog = setInterval(async () => {
      const video = videoRef.current;
      if (!video || manualStop.current || modeRef.current === 'idle' || video.paused || video.seeking || video.ended) return;

      const stamp = Date.now();
      if (Number.isFinite(video.currentTime) && video.currentTime > lastTimePosition.current + 0.12) {
        lastTimePosition.current = video.currentTime;
        lastProgressAt.current = stamp;
      }
      const noProgressMs = lastProgressAt.current ? stamp - lastProgressAt.current : stamp - startedAt.current;
      const waitingMs = waitingSince.current ? stamp - waitingSince.current : 0;
      const starved = video.readyState < 3 || waitingMs > 0;
      if (starved && noProgressMs >= 30000) {
        scheduleRecovery('playback position did not advance for ' + Math.round(noProgressMs / 1000) + ' seconds · readyState=' + video.readyState);
      }

      // The server measures bytes actually forwarded from Tuliprox; this is
      // independent of MSE's internal speed counter and works with blob URLs.
      try {
        const response = await fetch('/api/diagnostics', { cache: 'no-store' });
        if (response.ok) {
          const data = await response.json();
          const speed = data.streamTelemetry?.currentKBps;
          if (Number.isFinite(speed)) {
            setMetrics(previous => ({ ...previous, networkSpeed: Math.round(speed) + ' KB/s · proxy' }));
          }
        }
      } catch {}
    }, 5000);
    return () => {
      clearInterval(watchdog);
      if (recoveryTimer.current) clearTimeout(recoveryTimer.current);
      if (catalogRetryTimer.current) clearTimeout(catalogRetryTimer.current);
      if (recoveryStableTimer.current) clearTimeout(recoveryStableTimer.current);
      try { wsRef.current?.close(); } catch {}
      wsRef.current = null;
      try { engineRef.current?.destroy(); } catch {}
    };
  }, []);

  async function loadCatalog(isBackground = false) {
    if (!isBackground) {
      setLoading(true);
      setStatus('Loading live catalogue…');
      log('CATALOG CACHE CHECK started');
    }
    let cached = null;
    try {
      cached = await readCatalogCache();
      if (cached && Array.isArray(cached.channels) && Array.isArray(cached.categories)) {
        if (!isBackground) {
          setCategories(cached.categories);
          setChannels(cached.channels);
          setLastUpdated(cached.savedAt ? new Date(cached.savedAt).toLocaleString() : 'Local cache');
          setStatus('Local catalogue cache loaded · refreshing in background…');
          log('INDEXEDDB CACHE HIT · ' + cached.channels.length + ' channels · ' + cached.categories.length + ' categories');
        }
      } else {
        log('INDEXEDDB CACHE MISS');
      }
    } catch (error) {
      log('INDEXEDDB CACHE READ FAILED · ' + (error?.message || error), 'warn');
    }

    try {
      const [catData, streamData] = await Promise.all([
        api('/api/live/categories'),
        api('/api/live/streams')
      ]);
      if (!Array.isArray(streamData)) throw new Error(streamData?.error || 'Invalid live streams response');
      let nextCategories = Array.isArray(catData) ? catData : [];
      // Some Xtream-compatible outputs omit get_live_categories while each
      // stream still carries category_id/category_name. Derive a usable list.
      if (!nextCategories.length) {
        const derived = new Map();
        for (const item of streamData) {
          const id = item.category_id;
          const name = item.category_name;
          if (id != null) derived.set(String(id), { category_id: id, category_name: name || ('Category ' + id) });
        }
        nextCategories = [...derived.values()].sort((a, b) => String(a.category_name).localeCompare(String(b.category_name)));
        if (nextCategories.length) log('CATEGORIES DERIVED FROM STREAM CATALOGUE · ' + nextCategories.length, 'warn');
      }
      const snapshot = { categories: nextCategories, channels: streamData, savedAt: new Date().toISOString() };
      if (catalogRetryTimer.current) clearTimeout(catalogRetryTimer.current);
      catalogRetryTimer.current = null;
      catalogRetryAttempt.current = 0;
      setCategories(nextCategories);
      setChannels(streamData);
      setLastUpdated(now());
      const stored = await writeCatalogCache(snapshot);
      log('CATALOG REFRESHED · ' + streamData.length + ' live channels · ' + nextCategories.length + ' categories · IndexedDB ' + (stored ? 'saved' : 'unavailable'));
      setStatus('Catalogue ready · ' + streamData.length.toLocaleString() + ' live channels');
    } catch (error) {
      if (cached && Array.isArray(cached.channels)) {
        if (!isBackground) setStatus('Using saved catalogue · refresh will retry automatically');
        log('CATALOG REFRESH FAILED · retained IndexedDB snapshot · ' + (error?.message || error), 'warn');
      } else {
        if (!isBackground) setStatus('Catalogue error · ' + (error?.message || error));
        log('CATALOG ERROR · ' + (error?.message || error), 'error');
      }
      const retryDelays = [15000, 30000, 60000, 120000];
      if (!catalogRetryTimer.current && catalogRetryAttempt.current < retryDelays.length) {
        const attempt = ++catalogRetryAttempt.current;
        const wait = retryDelays[attempt - 1];
        log('CATALOG AUTO-RETRY · attempt ' + attempt + '/' + retryDelays.length + ' in ' + Math.round(wait / 1000) + 's', 'warn');
        catalogRetryTimer.current = setTimeout(() => {
          catalogRetryTimer.current = null;
          loadCatalog(true);
        }, wait);
      }
    } finally {
      if (!isBackground) setLoading(false);
    }
  }

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return channels.filter(channel =>
      (category === 'all' || String(channel.category_id) === String(category)) &&
      (!term || [channel.name, channel.stream_id, channel.category_name].some(value => String(value || '').toLowerCase().includes(term)))
    );
  }, [channels, category, search]);
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const pageChannels = useMemo(() => visible.slice((channelPage - 1) * PAGE_SIZE, channelPage * PAGE_SIZE), [visible, channelPage]);

  function updateVideoMetrics() {
    const video = videoRef.current;
    if (!video) return;
    const ahead = video.buffered.length
      ? Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime) : 0;
    if (!video.paused && Number.isFinite(video.currentTime) && video.currentTime > lastTimePosition.current + 0.12) {
      lastTimePosition.current = video.currentTime;
      lastProgressAt.current = Date.now();
    }
    setMetrics(previous => ({
      ...previous,
      buffer: ahead.toFixed(1) + ' s',
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime.toFixed(1) + ' s' : '—',
      resolution: video.videoWidth && video.videoHeight ? video.videoWidth + ' × ' + video.videoHeight : previous.resolution,
      readyState: ['Nothing', 'Metadata', 'Current data', 'Future data', 'Enough data'][video.readyState] || String(video.readyState),
      currentSrc: video.currentSrc ? new URL(video.currentSrc).pathname : '—'
    }));
  }

  async function diagnoseSelectedStream() {
    if (!selected || diagnosticBusy) return;
    setDiagnosticBusy(true);
    setStatus('Comparing direct Tuliprox and Cloudflare Worker paths…');
    log('STREAM DIAGNOSTIC STARTED · channel=' + selected.stream_id);
    try {
      const result = await api('/api/stream-diagnostic/' + encodeURIComponent(String(selected.stream_id)));
      setLastStreamDiagnostic(result);
      log('DIRECT TULIPROX · ' + result.directTuliprox.classification + ' · HTTP ' + result.directTuliprox.status + ' · ' + result.directTuliprox.firstChunkBytes + ' bytes · ' + result.directTuliprox.elapsedMs + ' ms',
        result.directTuliprox.firstChunkBytes > 0 ? 'info' : 'warn');
      log('CLOUDFLARE WORKER · ' + result.cloudflareWorker.classification + ' · HTTP ' + result.cloudflareWorker.status + ' · ' + result.cloudflareWorker.firstChunkBytes + ' bytes · ' + result.cloudflareWorker.elapsedMs + ' ms',
        result.cloudflareWorker.firstChunkBytes > 0 ? 'info' : 'warn');
      if (result.directTuliprox.detail) log('DIRECT RESPONSE DETAIL · ' + result.directTuliprox.detail, 'warn');
      if (result.cloudflareWorker.detail) log('WORKER RESPONSE DETAIL · ' + result.cloudflareWorker.detail, 'warn');
      log('STREAM DIAGNOSIS · ' + result.comparison, 'info');
      setStatus('Stream diagnosis · ' + result.comparison.replaceAll('_', ' '));
    } catch (error) {
      const message = error?.message || String(error);
      setStatus('Stream diagnosis failed · ' + message);
      log('STREAM DIAGNOSTIC FAILED · ' + message, 'error');
    } finally {
      setDiagnosticBusy(false);
    }
  }

  async function play(channel, requestedMode = 'mpegts', isRecovery = false) {
    if (!channel) return;
    if (requestedMode === 'mpegts' && !mpegts.isSupported()) {
      log('PLAYER AUTO-FALLBACK · MPEG-TS MSE unavailable; switching to AAC/HLS compatibility');
      return play(channel, 'hls-aac', isRecovery);
    }
    stop(false);
    manualStop.current = false;
    if (!isRecovery) recoveryAttempts.current = 0;
    firstFrameRecorded.current = false;
    waitingSince.current = 0;
    lastProgressAt.current = Date.now();
    lastTimePosition.current = -1;
    const currentGeneration = generation.current;
    selectedRef.current = channel;
    modeRef.current = requestedMode;
    setSelected(channel);
    setMode(requestedMode);
    setBusy(true);
    startedAt.current = performance.now();
    const ext = requestedMode === 'hls' ? 'm3u8' : (requestedMode === 'hls-aac' ? 'ts' : extensionOf(channel));
    const ticketMode = requestedMode === 'hls-aac' ? 'hls-aac' : (requestedMode === 'mpegts' && ext === 'm3u8' ? 'hls' : requestedMode);
    let ticket;
    try { ticket = await api('/api/stream-ticket/' + encodeURIComponent(String(channel.stream_id)) + '?mode=' + encodeURIComponent(ticketMode) + '&ext=' + encodeURIComponent(ext)); }
    catch (error) {
      setBusy(false); setStatus('Could not authorize stream · ' + (error?.message || error));
      log('STREAM TICKET FAILED · ' + (error?.message || error), 'error'); return;
    }
    const sourcePath = ticket.url;
    const source = new URL(sourcePath, window.location.origin).href;
    sourceRef.current = new URL(sourcePath, window.location.origin).pathname;
    connectPresence(channel.stream_id);
    p2pPeers.current = new Set();
    setP2pStats({ peers: 0, httpDownloaded: 0, p2pDownloaded: 0, p2pUploaded: 0 });
    setMetrics({ ...emptyMetrics(), firstFrame: 'Waiting…', protocol: requestedMode.toUpperCase() });
    setSession(previous => ({ ...previous, plays: previous.plays + 1, startedAt: now() }));
    setStatus('Starting ' + requestedMode.toUpperCase() + ' · ' + (channel.name || channel.stream_id));
    log('PLAY REQUEST · channel=' + channel.stream_id + ' · mode=' + requestedMode.toUpperCase() + ' · extension=' + ext);
    const video = videoRef.current;

    try {
      if (requestedMode === 'hls' || requestedMode === 'hls-aac' || (requestedMode === 'mpegts' && ext === 'm3u8')) {
        if (Hls.isSupported()) {
          const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          const weakNetwork = Boolean(connection && (
            connection.saveData ||
            /2g|3g/i.test(String(connection.effectiveType || '')) ||
            (Number.isFinite(connection.downlink) && connection.downlink > 0 && connection.downlink < 2.5)
          ));
          log('NETWORK PROFILE · ' + (connection?.effectiveType || 'unknown') +
            (Number.isFinite(connection?.downlink) ? ' · downlink=' + connection.downlink + ' Mbps' : '') +
            ' · ' + (weakNetwork ? 'buffer-protective' : 'standard'));
          const baseHlsConfig = {
            enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            maxBufferLength: weakNetwork ? 45 : 30,
            maxMaxBufferLength: weakNetwork ? 90 : 60
          };
          const uploadDisabled = weakNetwork || !p2pUploadAllowed;
          let hls;
          if (p2pEnabled) {
            const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
            hls = new HlsWithP2P({
              ...baseHlsConfig,
              p2p: {
                core: {
                  swarmId: 'jokstream-live-hls-v1-' + String(channel.stream_id),
                  segmentMemoryStorageLimit: 128,
                  announceTrackers: ['wss://tracker.novage.com.ua', 'wss://tracker.webtorrent.dev', 'wss://tracker.openwebtorrent.com'],
                  p2pMaxPeers: 4,
                  mainStream: { p2pMaxPeers: 4, simultaneousP2PDownloads: 2, simultaneousHttpDownloads: 2, isP2PUploadDisabled: uploadDisabled },
                  secondaryStream: { p2pMaxPeers: 4, simultaneousP2PDownloads: 2, simultaneousHttpDownloads: 2, isP2PUploadDisabled: uploadDisabled }
                },
                onHlsJsCreated(instance) {
                  const engine = instance.p2pEngine;
                  engine.addEventListener('onPeerConnect', params => {
                    p2pPeers.current.add(params.peerId);
                    setP2pStats(previous => ({ ...previous, peers: p2pPeers.current.size }));
                    log('P2P PEER CONNECTED · ' + params.peerId);
                  });
                  engine.addEventListener('onPeerClose', params => {
                    p2pPeers.current.delete(params.peerId);
                    setP2pStats(previous => ({ ...previous, peers: p2pPeers.current.size }));
                    log('P2P PEER CLOSED · ' + params.peerId, 'warn');
                  });
                  engine.addEventListener('onChunkDownloaded', (bytesLength, sourceType) => {
                    const key = sourceType === 'p2p' ? 'p2pDownloaded' : 'httpDownloaded';
                    setP2pStats(previous => ({ ...previous, [key]: previous[key] + (Number(bytesLength) || 0) }));
                  });
                  engine.addEventListener('onChunkUploaded', bytesLength => {
                    setP2pStats(previous => ({ ...previous, p2pUploaded: previous.p2pUploaded + (Number(bytesLength) || 0) }));
                  });
                }
              }
            });
            log('P2P MESH ENABLED · max 4 peers · 2 P2P downloads · upload=' + (uploadDisabled ? 'receive-only' : 'allowed'));
          } else {
            hls = new Hls(baseHlsConfig);
            log('P2P DISABLED · standard HLS/HTTP fallback');
          }
          engineRef.current = hls;
          hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
            log('HLS MANIFEST · levels=' + data.levels.length);
            setMetrics(previous => ({ ...previous, protocol: 'HLS · ' + data.levels.length + ' level(s)' }));
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
            const level = hls.levels[data.level];
            if (level) setMetrics(previous => ({ ...previous, networkSpeed: level.bitrate ? Math.round(level.bitrate / 1000) + ' kbps target' : previous.networkSpeed }));
          });
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (currentGeneration !== generation.current) return;
            log('HLS ERROR · ' + data.type + ' / ' + data.details + (data.response?.code ? ' · HTTP ' + data.response.code : ''), data.fatal ? 'error' : 'warn');
            if (data.fatal) {
              setSession(previous => ({ ...previous, errors: previous.errors + 1 }));
              setStatus('HLS error · ' + data.details + (data.response?.code ? ' · HTTP ' + data.response.code : ''));
              scheduleRecovery('fatal HLS error: ' + data.details + (data.response?.code ? ' HTTP ' + data.response.code : ''));
            }
          });
          hls.loadSource(source);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          log('NATIVE HLS · browser playback selected; P2P is not available in this native path, HTTP remains active');
          video.src = source;
        } else {
          throw new Error('HLS is not supported by this browser');
        }
      } else {
        if (!mpegts.isSupported()) throw new Error('MSE / MPEG-TS playback is not supported by this browser');
        const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        const weakNetwork = Boolean(connection && (
          connection.saveData ||
          /2g|3g/i.test(String(connection.effectiveType || '')) ||
          (Number.isFinite(connection.downlink) && connection.downlink > 0 && connection.downlink < 2.5)
        ));
        log('NETWORK PROFILE · ' + (connection?.effectiveType || 'unknown') +
          (Number.isFinite(connection?.downlink) ? ' · downlink=' + connection.downlink + ' Mbps' : '') +
          ' · ' + (weakNetwork ? 'buffer-protective' : 'standard'));
        const player = mpegts.createPlayer(
          { type: 'mpegts', isLive: true, url: source },
          {
            enableWorker: true, enableStashBuffer: true,
            stashInitialSize: weakNetwork ? 384 * 1024 : 192 * 1024,
            lazyLoad: false, liveBufferLatencyChasing: true,
            liveBufferLatencyMaxLatency: weakNetwork ? 24 : 12,
            liveBufferLatencyMinRemain: weakNetwork ? 8 : 3,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 45, autoCleanupMinBackwardDuration: 15
          }
        );
        engineRef.current = player;
        player.on(mpegts.Events.ERROR, (type, detail, info) => {
          if (currentGeneration !== generation.current) return;
          const message = [type, detail, info?.code, info?.msg].filter(Boolean).join(' / ');
          log('MPEGTS ERROR · ' + message, 'error');
          setSession(previous => ({ ...previous, errors: previous.errors + 1 }));
          setStatus('MPEG-TS error · ' + message);
          scheduleRecovery('MPEG-TS error: ' + message);
        });
        player.on(mpegts.Events.MEDIA_INFO, info => {
          if (currentGeneration !== generation.current) return;
          const videoCodec = info.videoCodec || 'Unknown';
          const audioCodec = info.audioCodec || 'Unknown';
          setMetrics(previous => ({ ...previous, videoCodec, audioCodec,
            aacCheck: modeRef.current === 'aac-transcode' ? (isAacCodec(audioCodec) ? 'AAC track detected · decode pending' : 'AAC track not detected · ' + audioCodec) : previous.aacCheck,
            resolution: info.width && info.height ? info.width + ' × ' + info.height : previous.resolution }));
          log('MEDIA INFO · video=' + videoCodec + ' · audio=' + audioCodec);
          if (modeRef.current === 'aac-transcode') log(isAacCodec(audioCodec) ? 'AAC TRANSCODE · AAC output track detected' : 'AAC TRANSCODE · output audio is ' + audioCodec, isAacCodec(audioCodec) ? 'info' : 'warn');
        });
        player.on(mpegts.Events.STATISTICS_INFO, info => {
          if (currentGeneration !== generation.current) return;
          setMetrics(previous => ({
            ...previous,
            networkSpeed: Number.isFinite(info.speed) ? info.speed.toFixed(0) + ' KB/s' : previous.networkSpeed,
            decodedFrames: Number.isFinite(info.decodedFrames) ? String(info.decodedFrames) : previous.decodedFrames,
            droppedFrames: Number.isFinite(info.droppedFrames) ? String(info.droppedFrames) : previous.droppedFrames
          }));
        });
        player.attachMediaElement(video);
        player.load();
      }
      video.playsInline = true;
      await video.play();
      if (currentGeneration !== generation.current) return;
      setStatus('Playback started · waiting for media data…');
    } catch (error) {
      if (currentGeneration !== generation.current || error?.name === 'AbortError') return;
      setStatus('Playback failed · ' + (error?.message || error));
      log('START ERROR · ' + (error?.message || error), 'error');
      setSession(previous => ({ ...previous, errors: previous.errors + 1 }));
    } finally {
      if (currentGeneration === generation.current) setBusy(false);
    }
  }

  function onPlaying() {
    if (recoveryTimer.current) {
      clearTimeout(recoveryTimer.current);
      recoveryTimer.current = null;
      log('PENDING RECOVERY CANCELLED · playback resumed before the retry was needed');
    }
    if (waitingSince.current) {
      const waitedMs = Math.max(0, Date.now() - waitingSince.current);
      setSession(previous => ({ ...previous, bufferingSeconds: Number(((previous.bufferingSeconds || 0) + waitedMs / 1000).toFixed(1)) }));
      log('BUFFER RECOVERED · waited ' + (waitedMs / 1000).toFixed(1) + 's · playback advanced again', waitedMs >= 5000 ? 'warn' : 'info');
    }
    waitingSince.current = 0;
    lastProgressAt.current = Date.now();
    if (videoRef.current) lastTimePosition.current = videoRef.current.currentTime;
    if (recoveryStableTimer.current) clearTimeout(recoveryStableTimer.current);
    const stableVideo = videoRef.current;
    const stableStart = stableVideo?.currentTime || 0;
    recoveryStableTimer.current = setTimeout(() => {
      recoveryStableTimer.current = null;
      if (!manualStop.current && stableVideo && !stableVideo.paused && stableVideo.currentTime >= stableStart + 15) {
        recoveryAttempts.current = 0;
        log('RECOVERY WINDOW RESET · playback advanced continuously for 30s; retry budget restored');
      }
    }, 30000);
    const elapsed = ((performance.now() - startedAt.current) / 1000).toFixed(2);
    if (!firstFrameRecorded.current) {
      firstFrameRecorded.current = true;
      setMetrics(previous => ({ ...previous, firstFrame: elapsed + ' s' }));
      log('PLAYING · first frame in ' + elapsed + ' s');
      if (modeRef.current === 'aac-transcode' || modeRef.current === 'hls-aac') log('AAC COMPATIBILITY · player accepted the transcoded AAC stream');
    }
    setStatus('PLAYING · ' + (selectedRef.current?.name || 'Live channel'));
    updateVideoMetrics();
  }
  function onWaiting() {
    if (!waitingSince.current) {
      waitingSince.current = Date.now();
      setSession(previous => ({ ...previous, waitingEvents: (previous.waitingEvents || 0) + 1 }));
      setStatus('Buffering · waiting for stream data…');
      log('BUFFERING STARTED · waiting for media data', 'warn');
    }
  }
  function onStalled() {
    if (!waitingSince.current) waitingSince.current = Date.now();
    setStatus('Network stalled · no new media data received');
    log('NETWORK STALLED · recovery watchdog armed', 'warn');
    setSession(previous => ({ ...previous, stalls: previous.stalls + 1 }));
  }
  function onError() {
    const video = videoRef.current;
    if (!video || !video.error) return;
    const message = 'HTMLMediaError code=' + video.error.code + ' · ' + (video.error.message || 'No browser detail');
    setStatus(message);
    log(message, 'error');
    scheduleRecovery('HTML media error: ' + message);
  }

  async function copyReport() {
    const video = videoRef.current;
    let serverDiagnostics = 'unavailable';
    try {
      const response = await fetch('/api/diagnostics', { cache: 'no-store' });
      if (response.ok) serverDiagnostics = JSON.stringify(await response.json());
    } catch (error) {
      serverDiagnostics = 'request failed: ' + (error?.message || error);
    }
    const report = [
      'JOKSTREAM LIVE · PLAYBACK DIAGNOSTIC REPORT',
      'Generated: ' + new Date().toISOString(),
      'Catalogue: ' + channels.length + ' channels · ' + categories.length + ' categories',
      'Upstream: Tuliprox direct catalogue · stream path uses Cloudflare Worker with direct Tuliprox fallback when enabled.',
      'Delivery: signed short-lived stream tickets · temporary FFmpeg HLS/AAC · WebSocket presence · optional WebRTC P2P for HLS.',
      'Catalogue cache: IndexedDB local snapshot with background refresh; duplicate in-flight GETs coalesced in the browser; server-side upstream cache enabled.',
      'Server catalogue diagnostics: ' + serverDiagnostics,
      'Last direct-vs-Worker stream diagnostic: ' + (lastStreamDiagnostic ? JSON.stringify(lastStreamDiagnostic) : 'Not run'),
      'Last catalogue update: ' + lastUpdated,
      'Selected channel: ' + (selected?.name || 'None') + ' · ID ' + (selected?.stream_id || '—'),
      'Playback mode: ' + mode,
      'Stream URL: ' + (sourceRef.current || '—'),
      'Status: ' + status,
      'Session: plays=' + session.plays + ', errors=' + session.errors + ', stalls=' + session.stalls + ', recoveries=' + (session.recoveries || 0) + ', waitingEvents=' + (session.waitingEvents || 0) + ', bufferingSeconds=' + (session.bufferingSeconds || 0) + ', started=' + session.startedAt,
      'Metrics: ' + JSON.stringify(metrics),
      'Browser: ' + navigator.userAgent,
      'MSE: ' + (typeof MediaSource !== 'undefined'),
      'MPEG-TS supported: ' + mpegts.isSupported(),
      'HLS.js supported: ' + Hls.isSupported(),
      'AAC playback capability: ' + (video?.canPlayType('audio/aac') || 'unknown'),
      'P2P: enabled=' + p2pEnabled + ', uploadAllowed=' + p2pUploadAllowed + ', peers=' + p2pStats.peers + ', viewers=' + liveViewers + ', httpRx=' + p2pStats.httpDownloaded + ', p2pRx=' + p2pStats.p2pDownloaded + ', p2pTx=' + p2pStats.p2pUploaded + '. Weak connections are receive-only. HTTP fallback remains enabled.',
      'Video element: readyState=' + (video?.readyState ?? '—') + ', networkState=' + (video?.networkState ?? '—'),
      '',
      'EVENT LOG (newest first)',
      ...logs.map(item => '[' + item.time + '] [' + item.level.toUpperCase() + '] ' + item.message)
    ].join('\n');
    navigator.clipboard?.writeText(report).then(
      () => { setStatus('Diagnostic report copied to clipboard'); log('REPORT COPIED'); },
      error => { setStatus('Clipboard unavailable · ' + (error?.message || error)); log('REPORT COPY FAILED', 'error'); }
    );
  }

  const chosenExtension = selected ? extensionOf(selected) : '—';

  return <main className="lab-root">
    <header className="lab-top">
      <div>
        <div className="lab-kicker">LIVE STREAMING · DIRECT TULIPROX · SMART DELIVERY</div>
        <h1>JOKSTREAM <span>LIVE</span></h1>
        <p>Live channels · Android / iPhone playback · optional WebRTC P2P delivery</p>
      </div>
      <span className="lab-pill">{loading ? 'CONNECTING' : 'LIVE SERVICE'}</span>
    </header>

    <section className="live-intro">
      <div><small>DIRECT LIVE CATALOGUE</small><strong>Channels from Tuliprox</strong><span>No D1 sync wait and no permanent video storage.</span></div>
      <div><small>DEVICE COMPATIBILITY</small><strong>MPEG-TS · AAC · HLS</strong><span>Separate playback paths for browsers and mobile devices.</span></div>
      <div><small>OPTIONAL PEER DELIVERY</small><strong>WebRTC P2P mesh</strong><span>HLS segments can be shared by viewers; HTTP remains the fallback.</span></div>
    </section>

    <section className="lab-card player-card">
      <div className="lab-section-title">
        <div><small>01 / LIVE PLAYBACK</small><h2>{selected?.name || 'Select a channel to begin testing'}</h2></div>
        <b>{mode === 'idle' ? 'READY' : mode.toUpperCase()}</b>
      </div>
      <video ref={videoRef} className="lab-video" controls playsInline preload="none"
        onPlaying={onPlaying} onWaiting={onWaiting} onStalled={onStalled}
        onTimeUpdate={updateVideoMetrics} onLoadedMetadata={updateVideoMetrics} onError={onError} />
      <div className="lab-status">{status}</div>
      <div className="selected-channel"><b>{selected?.name || 'No channel selected'}</b><span>{selected ? 'ID ' + selected.stream_id + ' · ' + chosenExtension.toUpperCase() : 'Choose a channel from the catalogue'}</span></div>
      <div className="lab-actions">
        <button disabled={!selected || busy} onClick={() => play(selected, 'mpegts')}>▶ Watch · MPEG-TS</button>
        <button className="report-button" disabled={!selected || diagnosticBusy} onClick={diagnoseSelectedStream}>{diagnosticBusy ? 'Diagnosing…' : 'Test connection'}</button>
        <button className="hls-button" disabled={!selected || busy} onClick={() => play(selected, 'hls')}>HLS Source</button>
        <button className="aac-button" disabled={!selected || busy} onClick={() => play(selected, 'aac-transcode')}>♫ AAC MPEG-TS</button>
        <button className="hls-button" disabled={!selected || busy} onClick={() => play(selected, 'hls-aac')}>iPhone HLS + AAC · P2P</button>
        <button className="stop-button" onClick={() => { stop(); recoveryAttempts.current = 0; setMode('idle'); modeRef.current = 'idle'; setStatus('Playback stopped'); log('PLAYBACK STOPPED'); }}>Stop</button>
        <button className="report-button" onClick={copyReport}>Copy All Report</button>
      </div>
      <div className="live-options">
        <label><input type="checkbox" checked={p2pEnabled} onChange={event => setP2pEnabled(event.target.checked)} /> Enable optional P2P for HLS</label>
        <label><input type="checkbox" checked={p2pUploadAllowed} onChange={event => setP2pUploadAllowed(event.target.checked)} /> Allow this device to share when connection is strong</label>
        <span>{liveViewers} viewer(s) · {p2pStats.peers} P2P peer(s) · P2P ↓ {(p2pStats.p2pDownloaded / 1048576).toFixed(2)} MB · ↑ {(p2pStats.p2pUploaded / 1048576).toFixed(2)} MB</span>
        <small className="p2p-privacy">P2P is opt-in. When enabled, your network IP may be visible to connected peers. Disable it for HTTP-only playback.</small>
      </div>
      <p className="lab-hint">MPEG-TS remains the primary route. AAC MPEG-TS preserves the verified video-copy/audio-AAC conversion. iPhone HLS + AAC creates short-lived rolling HLS segments in temporary server storage only. P2P shares HLS segments through WebRTC DataChannels; weak connections are automatically receive-only. If P2P is unavailable, HLS continues over HTTP.</p>
    </section>

    <section className="lab-grid">
      <div className="lab-card">
        <div className="lab-section-title"><div><small>02 / LIVE CATALOGUE</small><h2>Channels</h2></div><b>{visible.length.toLocaleString()} / {channels.length.toLocaleString()}</b></div>
        <div className="gateway-filters">
          <select value={category} onChange={event => { setCategory(event.target.value); setChannelPage(1); }}>
            <option value="all">All categories</option>
            {categories.map((item, index) => <option key={item.category_id ?? index} value={String(item.category_id)}>{item.category_name}</option>)}
          </select>
          <input className="lab-search" value={search} onChange={event => { setSearch(event.target.value); setChannelPage(1); }} placeholder="Search channels, IDs or categories…" />
        </div>
        <div className="lab-list">
          {pageChannels.map(channel => (
            <button key={channel.stream_id} className={'lab-channel ' + (selected?.stream_id === channel.stream_id ? 'chosen' : '')}
              onClick={() => { setSelected(channel); selectedRef.current = channel; const preferredMode = /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'hls-aac' : 'mpegts'; log('CHANNEL SELECTED · ' + channel.stream_id + ' · automatic mode=' + preferredMode); play(channel, preferredMode); }}>
              <span><b>{channel.name}</b><small>{channel.category_name || 'Live'} · ID {channel.stream_id}</small></span>
              <i>{selected?.stream_id === channel.stream_id ? '●' : '▶'}</i>
            </button>
          ))}
        </div>
        <div className="channel-pagination">
          <span>{visible.length.toLocaleString()} channels · page {channelPage} / {pageCount}</span>
          <div>
            <button disabled={channelPage <= 1} onClick={() => setChannelPage(page => Math.max(1, page - 1))}>Previous</button>
            <button disabled={channelPage >= pageCount} onClick={() => setChannelPage(page => Math.min(pageCount, page + 1))}>Next</button>
          </div>
        </div>
      </div>

      <aside className="lab-card">
        <div className="lab-section-title"><div><small>03 / LIVE DIAGNOSTICS</small><h2>Playback telemetry</h2></div></div>
        <div className="lab-metric"><span>Time to first frame</span><b>{metrics.firstFrame}</b></div>
        <div className="lab-metric"><span>Video codec</span><b>{metrics.videoCodec}</b></div>
        <div className="lab-metric"><span>Audio codec</span><b>{metrics.audioCodec}</b></div>
        <div className="lab-metric"><span>AAC audio check</span><b>{metrics.aacCheck}</b></div>
        <div className="lab-metric"><span>Resolution</span><b>{metrics.resolution}</b></div>
        <div className="lab-metric"><span>Buffer ahead</span><b>{metrics.buffer}</b></div>
        <div className="lab-metric"><span>Playback position</span><b>{metrics.currentTime}</b></div>
        <div className="lab-metric"><span>Network speed</span><b>{metrics.networkSpeed}</b></div>
        <div className="lab-metric"><span>Decoded / dropped frames</span><b>{metrics.decodedFrames} / {metrics.droppedFrames}</b></div>
        <div className="lab-metric"><span>Media ready state</span><b>{metrics.readyState}</b></div>
        <div className="lab-metric"><span>Protocol</span><b>{metrics.protocol}</b></div>
        <div className="lab-metric"><span>MSE support</span><b>{typeof MediaSource !== 'undefined' ? 'Available' : 'Unavailable'}</b></div>
        <div className="lab-metric"><span>MPEG-TS support</span><b>{mpegts.isSupported() ? 'Available' : 'Unavailable'}</b></div>
        <div className="lab-metric"><span>HLS.js support</span><b>{Hls.isSupported() ? 'Available' : 'Native / unavailable'}</b></div>
        <div className="lab-metric"><span>Session plays / errors / stalls / recoveries</span><b>{session.plays} / {session.errors} / {session.stalls} / {session.recoveries || 0}</b></div>
        <div className="lab-log">
          <div className="log-heading"><b>Event & Error Log</b><span>{logs.length} events</span></div>
          {logs.length ? logs.map((item, index) => <div className={'log-entry ' + item.level} key={index}><time>{item.time}</time><span>{item.message}</span></div>) : <p>No events recorded yet.</p>}
        </div>
      </aside>
    </section>
    <footer className="lab-footer">JOKSTREAM LIVE · SECURE SERVER-SIDE PROVIDER RELAY · OPTIONAL PEER-ASSISTED HLS</footer>
  </main>;
}
