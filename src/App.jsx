import React, { useCallback, useEffect, useMemo, useState } from 'react';
import LivePlayer from './LivePlayer.jsx';

const API = 'https://jokstream-api.abdonarjah.workers.dev';

async function getJson(url, options = {}) {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, ...options });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

export default function App() {
  const [channels, setChannels] = useState([]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [playerStatus, setPlayerStatus] = useState('Choose a channel to begin.');
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [lastUpdated, setLastUpdated] = useState('');

  const loadChannels = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getJson(API + '/api/catalog?kind=live&page=1&limit=100', {
        signal: AbortSignal.timeout(20000),
        cache: 'no-store'
      });
      if (data.ok === false || !Array.isArray(data.items)) throw new Error(data.error || 'Invalid channel catalogue');
      const rows = data.items.map(item => ({
        id: String(item.stream_id ?? item.id ?? ''),
        name: item.name || item.title || 'Live channel',
        category: item.category_name || item.categoryName || 'Other',
        logo: item.stream_icon || item.logo || ''
      })).filter(item => item.id);
      setChannels(rows);
      setCatalogTotal(Number(data.total || rows.length));
      setLastUpdated(new Date().toLocaleTimeString());
      if (!selectedId && rows.length) setSelectedId(rows[0].id);
    } catch (err) {
      setError('Could not load channels: ' + (err?.message || err));
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => { loadChannels(); }, []);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? channels.filter(channel => (channel.name + ' ' + channel.category).toLowerCase().includes(term)) : channels;
  }, [channels, query]);

  const selected = channels.find(channel => channel.id === selectedId) || null;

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

      <section className="lab-player-card">
        <div className="section-heading">
          <div><small>01 / BASELINE</small><h2>Live player</h2></div>
          <span className="baseline-tag">Original player logic</span>
        </div>
        {selected ? <LivePlayer channel={selected} onStatus={setPlayerStatus} /> :
          <div className="empty-player">Select a channel below to test playback.</div>}
      </section>

      <section className="lab-grid">
        <div className="lab-panel">
          <div className="section-heading">
            <div><small>02 / SOURCE CATALOGUE</small><h2>Choose channel</h2></div>
            <button className="refresh" onClick={loadChannels} disabled={loading}>{loading ? 'Loading…' : '↻ Refresh'}</button>
          </div>
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search channel or category…" />
          <div className="catalog-meta">{filtered.length} shown · {catalogTotal.toLocaleString()} total in API catalogue</div>
          {error && <div className="error">{error}</div>}
          <div className="channel-list">
            {filtered.map(channel => (
              <button key={channel.id} className={'channel-row ' + (channel.id === selectedId ? 'active' : '')} onClick={() => setSelectedId(channel.id)}>
                <span className="channel-logo">{channel.logo ? <img src={channel.logo} alt="" loading="lazy" /> : 'TV'}</span>
                <span className="channel-copy"><b>{channel.name}</b><small>{channel.category} · ID {channel.id}</small></span>
                <span className="select-mark">{channel.id === selectedId ? '●' : '○'}</span>
              </button>
            ))}
            {!loading && !filtered.length && <div className="empty-list">No matching channels in the first 100 catalogue entries.</div>}
          </div>
        </div>

        <aside className="lab-panel diagnostics">
          <div className="section-heading"><div><small>03 / DIAGNOSTICS</small><h2>Session status</h2></div></div>
          <div className="diagnostic-line"><span>Selected channel</span><b>{selected?.name || 'None'}</b></div>
          <div className="diagnostic-line"><span>Channel ID</span><b>{selected?.id || '—'}</b></div>
          <div className="diagnostic-line"><span>Player status</span><b className="status-value">{playerStatus}</b></div>
          <div className="diagnostic-line"><span>Browser MSE</span><b>{typeof window !== 'undefined' && 'MediaSource' in window ? 'Available' : 'Unavailable'}</b></div>
          <div className="diagnostic-line"><span>Catalogue refreshed</span><b>{lastUpdated || 'Not yet'}</b></div>
          <div className="diagnostic-note">This first stage intentionally uses the existing live player path without changing its buffering or transport behavior.</div>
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