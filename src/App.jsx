import DirectTuliproxTest from './DirectTuliproxTest.jsx';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import LivePlayer from './LivePlayer.jsx';

const API = 'https://jokstream-api.abdonarjah.workers.dev';

async function getJson(url, options = {}) {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, ...options });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

// Keep the same canonical stream ID and catalogue field mapping as production JOKSTREAM.
function normalizeChannels(rows, categoryMap) {
  return rows.map(item => {
    const categoryId = String(item.category_id ?? item.categoryId ?? '');
    return {
      id: String(item.stream_id ?? item.id ?? item.streamId ?? ''),
      name: item.name || item.title || 'Channel',
      categoryId,
      category: item.category_name || item.categoryName || categoryMap.get(categoryId) || 'Other',
      logo: item.stream_icon || item.streamIcon || item.logo || ''
    };
  }).filter(item => item.id);
}

export default function App() {
  const [channels, setChannels] = useState([]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [playerStatus, setPlayerStatus] = useState('Choose a channel to begin.');
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [lastUpdated, setLastUpdated] = useState('');
  const [page, setPage] = useState(0);
  const [categories, setCategories] = useState([]);
  const [pathProbe, setPathProbe] = useState('Not tested yet.');
  const [probing, setProbing] = useState(false);

  const fetchPage = useCallback(async pageNumber => {
    let data;
    try {
      data = await getJson(API + '/api/catalog?kind=live&page=' + pageNumber + '&limit=100', {
        signal: AbortSignal.timeout(20000), cache: 'no-store'
      });
    } catch {
      // Same compatibility fallback used by the production site's live catalogue.
      data = await getJson(API + '/api?action=get_live_streams&page=' + pageNumber + '&limit=100', {
        signal: AbortSignal.timeout(20000), cache: 'no-store'
      });
    }
    if (data.ok === false || !Array.isArray(data.items)) {
      throw new Error(data.error || 'Invalid channel page ' + pageNumber);
    }
    return data;
  }, []);

  const loadChannels = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [first, categoryData] = await Promise.all([
        fetchPage(1),
        getJson(API + '/api?action=get_live_categories&page=1&limit=500', {
          signal: AbortSignal.timeout(15000), cache: 'no-store'
        }).catch(() => ({ items: [] }))
      ]);
      const categoryRows = Array.isArray(categoryData.items) ? categoryData.items : [];
      const categoryMap = new Map(categoryRows.map(item => [
        String(item.category_id ?? item.categoryId ?? ''),
        item.category_name || item.name || 'Other'
      ]));
      const rows = normalizeChannels(first.items, categoryMap);
      setCategories(categoryRows);
      setChannels(rows);
      setCatalogTotal(Number(first.total || rows.length));
      setPage(1);
      setLastUpdated(new Date().toLocaleTimeString());
      // Deliberately do not auto-play the first catalogue entry. Production waits
      // for an explicit user channel selection; the first entry may not be playable.
      setSelectedId('');
      setPlayerStatus('Choose a channel to begin.');
    } catch (err) {
      setError('Could not load channels: ' + (err?.message || err));
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    if (loadingMore || channels.length >= catalogTotal) return;
    setLoadingMore(true);
    setError('');
    try {
      const nextPage = page + 1;
      const data = await fetchPage(nextPage);
      const categoryMap = new Map(categories.map(item => [
        String(item.category_id ?? item.categoryId ?? ''),
        item.category_name || item.name || 'Other'
      ]));
      const additions = normalizeChannels(data.items, categoryMap);
      setChannels(previous => {
        const byId = new Map(previous.map(channel => [channel.id, channel]));
        additions.forEach(channel => byId.set(channel.id, channel));
        return Array.from(byId.values());
      });
      setCatalogTotal(Number(data.total || catalogTotal));
      setPage(nextPage);
    } catch (err) {
      setError('Could not load page ' + (page + 1) + ': ' + (err?.message || err));
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, channels.length, catalogTotal, page, fetchPage, categories]);

  useEffect(() => { loadChannels(); }, [loadChannels]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? channels.filter(channel =>
      (channel.name + ' ' + channel.category).toLowerCase().includes(term)
    ) : channels;
  }, [channels, query]);

  const selected = channels.find(channel => channel.id === selectedId) || null;

  // Diagnose response headers and first stream bytes separately.
  // This is read-only and immediately cancels after the first chunk.
  const testStreamPath = async () => {
    if (!selected?.id || probing) return;
    setProbing(true);
    setPathProbe('Waiting for relay response headers…');
    const controller = new AbortController();
    let reader;
    let timer;
    let stage = 'headers';
    try {
      const url = 'https://jokstream-audio-relay.onrender.com/audio/live/' +
        encodeURIComponent(selected.id) + '.ts';
      timer = window.setTimeout(() => controller.abort(), 15000);
      const response = await fetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal });
      window.clearTimeout(timer);
      const type = response.headers.get('content-type') || 'unknown content-type';
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        setPathProbe('Relay replied HTTP ' + response.status + ' · ' + type +
          (detail ? ' · ' + detail.slice(0, 120) : ''));
        return;
      }
      if (!response.body) {
        setPathProbe('HTTP ' + response.status + ' headers received · response has no readable body');
        return;
      }
      reader = response.body.getReader();
      stage = 'first-byte';
      setPathProbe('HTTP ' + response.status + ' headers received · waiting for first MPEG-TS bytes…');
      timer = window.setTimeout(() => controller.abort(), 15000);
      const first = await reader.read();
      window.clearTimeout(timer);
      if (first.done || !first.value?.byteLength) {
        setPathProbe('HTTP ' + response.status + ' headers received · stream ended without data');
      } else {
        const bytes = first.value;
        const sync = Array.from(bytes.slice(0, Math.min(8, bytes.length)))
          .map(value => value.toString(16).padStart(2, '0')).join(' ');
        setPathProbe('HTTP ' + response.status + ' · ' + type + ' · received ' +
          bytes.length + ' bytes · first bytes: ' + sync);
      }
    } catch (err) {
      const reason = err?.name === 'AbortError'
        ? (stage === 'headers'
          ? 'No HTTP response headers after 15 seconds'
          : 'HTTP response headers arrived, but no stream bytes after 15 seconds')
        : 'Request failed: ' + (err?.message || String(err));
      setPathProbe(reason + (stage === 'headers'
        ? ' · relay reachability, CORS or relay startup'
        : ' · upstream stream or FFmpeg output'));
    } finally {
      window.clearTimeout(timer);
      try { await reader?.cancel(); } catch {}
      controller.abort();
      setProbing(false);
    }
  };

  return (
    <main className="lab-shell">
      <header className="lab-header">
        <div>
          <div className="eyebrow">INDEPENDENT TEST ENVIRONMENT</div>
          <h1>JOKSTREAM <span>PLAYER LAB</span></h1>
          <p>Baseline playback first. Smart caching and peer delivery will be added in isolated stages.</p>
        </div>
        <div className="lab-status"><i /> LAB ONLY</div>
      </header>

      <DirectTuliproxTest />

      <section className="lab-player-card">
        <div className="section-heading">
          <div><small>01 / BASELINE</small><h2>Live player</h2></div>
          <span className="baseline-tag">Original player logic</span>
        </div>
        {selected ? <LivePlayer key={selected.id} channel={selected} onStatus={setPlayerStatus} /> :
          <div className="empty-player">Select a channel below to test playback.</div>}
      </section>

      <section className="lab-grid">
        <div className="lab-panel">
          <div className="section-heading">
            <div><small>02 / SOURCE CATALOGUE</small><h2>Choose channel</h2></div>
            <button className="refresh" onClick={loadChannels} disabled={loading}>{loading ? 'Loading…' : '↻ Refresh'}</button>
          </div>
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search channel or category…" />
          <div className="catalog-meta">{filtered.length} shown · {catalogTotal.toLocaleString()} total · page {page}</div>
          {error && <div className="error">{error}</div>}
          <div className="channel-list">
            {filtered.map(channel => (
              <button key={channel.id} className={'channel-row ' + (channel.id === selectedId ? 'active' : '')} onClick={() => {
                setSelectedId(channel.id);
                setPlayerStatus('Connecting to ' + channel.name + '…');
              }}>
                <span className="channel-logo">{channel.logo ? <img src={channel.logo} alt="" loading="lazy" /> : 'TV'}</span>
                <span className="channel-copy"><b>{channel.name}</b><small>{channel.category} · ID {channel.id}</small></span>
                <span className="select-mark">{channel.id === selectedId ? '●' : '○'}</span>
              </button>
            ))}
            {!loading && !filtered.length && <div className="empty-list">No matching channels in the loaded pages.</div>}
          </div>
          {channels.length < catalogTotal && <button className="refresh" onClick={loadMore} disabled={loadingMore || loading}>
            {loadingMore ? 'Loading next page…' : 'Load next 100 channels'}
          </button>}
        </div>

        <aside className="lab-panel diagnostics">
          <div className="section-heading"><div><small>03 / DIAGNOSTICS</small><h2>Session status</h2></div></div>
          <div className="diagnostic-line"><span>Selected channel</span><b>{selected?.name || 'None'}</b></div>
          <div className="diagnostic-line"><span>Channel ID</span><b>{selected?.id || '—'}</b></div>
          <div className="diagnostic-line"><span>Player status</span><b className="status-value">{playerStatus}</b></div>
          <div className="diagnostic-line"><span>Browser MSE</span><b>{typeof window !== 'undefined' && 'MediaSource' in window ? 'Available' : 'Unavailable'}</b></div>
          <div className="diagnostic-line"><span>Stream path test</span><b className="status-value">{pathProbe}</b></div>
          <button className="refresh" onClick={testStreamPath} disabled={!selected || probing}>
            {probing ? 'Testing stream path…' : 'Test selected channel stream path'}
          </button>
          <div className="diagnostic-line"><span>Loaded channels</span><b>{channels.length.toLocaleString()} / {catalogTotal.toLocaleString()}</b></div>
          <div className="diagnostic-line"><span>Catalogue refreshed</span><b>{lastUpdated || 'Not yet'}</b></div>
          <div className="diagnostic-note">The catalogue now uses production JOKSTREAM's API routes, canonical stream IDs, field normalization and category mapping. Playback URL and mpegts.js settings remain identical to production.</div>
        </aside>
      </section>

      <section className="roadmap">
        <div className="section-heading"><div><small>04 / CONTROLLED ROADMAP</small><h2>Engine modules</h2></div></div>
        <div className="module-grid">
          <article className="module active-module"><b>01</b><strong>Baseline player</strong><span>Current deployed player logic copied for comparison.</span><em>ACTIVE</em></article>
          <article className="module"><b>02</b><strong>Local segment cache</strong><span>IndexedDB storage, quotas, expiry and cache integrity.</span><em>PLANNED</em></article>
          <article className="module"><b>03</b><strong>Request coalescing</strong><span>Deduplicate simultaneous requests and reuse valid segments.</span><em>PLANNED</em></article>
          <article className="module"><b>04</b><strong>Adaptive buffer & recovery</strong><span>Measure stalls and recover without destabilizing playback.</span><em>PLANNED</em></article>
          <article className="module"><b>05</b><strong>Browser-to-browser cache</strong><span>Optional peer-assisted segment exchange with strict limits.</span><em>PLANNED</em></article>
          <article className="module"><b>06</b><strong>P2P coordination</strong><span>WebRTC, peer scoring, upload caps and automatic source fallback.</span><em>PLANNED</em></article>
        </div>
      </section>

      <footer>JOKSTREAM PLAYER LAB · SEPARATE FROM THE PRODUCTION WEBSITE · NO PRODUCTION CODE IS MODIFIED</footer>
    </main>
  );
}
