import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Radio, Search, Play, RefreshCw, Users, MessageCircle, Menu, X, Tv, Wifi, ShieldCheck } from 'lucide-react';
import LivePlayer from './components/LivePlayer.jsx';
import ChatRoom from './components/ChatRoom.jsx';

const AD_URL = 'https://asiafilm.org/4/a1fe867df81b1ed0dba6d915dd30c1d2';
const PAGE_SIZE = 500;
const ADULT = /(adult|xxx|porn|porno|erotic|erotica|playboy|brazzers|hustler|dorcel|penthouse|18\s*\+|للكبار|للبالغين|اباحي|إباحي|بورنو|بورن|سكس|جنسي|جنسية|عري)/i;

async function getJson(path, timeout = 25000) {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(timeout) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail || body.error || 'HTTP ' + response.status);
  return body;
}

export default function App() {
  const [channels, setChannels] = useState([]);
  const [groups, setGroups] = useState([]);
  const [selectedGroup, setSelectedGroup] = useState('All');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Ready to connect');
  const [menuOpen, setMenuOpen] = useState(false);
  const [p2pEnabled, setP2pEnabled] = useState(false);
  const [p2pUpload, setP2pUpload] = useState(() => {
    const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    return Boolean(c && !c.saveData && !/2g|3g/i.test(String(c.effectiveType || '')) && (!Number.isFinite(c.downlink) || c.downlink >= 2.5));
  });
  const [adVisible, setAdVisible] = useState(true);
  const [viewerCount, setViewerCount] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(250);
  const loadLock = useRef(false);

  const loadCatalog = useCallback(async (force = false) => {
    if (loadLock.current) return;
    loadLock.current = true;
    setLoading(true); setError(''); setStatus('Connecting to Tuliprox…');
    try {
      const first = await getJson('/api/live/catalog?page=1&limit=' + PAGE_SIZE + (force ? '&refresh=1' : ''));
      if (!Array.isArray(first.items)) throw new Error('Invalid catalogue response');
      const totalPages = Math.max(1, Number(first.pages || 1));
      const rows = first.items.slice();
      setProgress({ loaded: rows.length, total: Number(first.total || rows.length) });
      const categories = Array.isArray(first.categories) ? first.categories : [];
      const categoryMap = new Map(categories.map(x => [String(x.category_id ?? x.categoryId ?? ''), x.category_name || x.name || 'Other']));
      for (let start = 2; start <= totalPages; start += 4) {
        const pages = [];
        for (let page = start; page < Math.min(start + 4, totalPages + 1); page += 1) pages.push(page);
        const batch = await Promise.all(pages.map(page => getJson('/api/live/catalog?page=' + page + '&limit=' + PAGE_SIZE)));
        for (const result of batch) {
          if (!Array.isArray(result.items)) throw new Error('Catalogue page is incomplete');
          rows.push(...result.items);
          setProgress({ loaded: rows.length, total: Number(first.total || rows.length) });
        }
      }
      const normalized = rows.map(row => {
        const categoryId = String(row.category_id ?? row.categoryId ?? '');
        const categoryName = row.category_name || row.categoryName || categoryMap.get(categoryId) || 'Other';
        return {
          id: String(row.stream_id ?? row.id ?? row.streamId ?? ''),
          name: row.name || row.title || 'Channel',
          categoryId,
          categoryName,
          logo: row.stream_icon || row.streamIcon || row.logo || ''
        };
      }).filter(row => row.id && !ADULT.test([row.name, row.categoryName].join(' ')));
      const unique = [...new Map(normalized.map(row => [row.id, row])).values()]
        .sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.name.localeCompare(b.name));
      const names = [...new Set(unique.map(x => x.categoryName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      setChannels(unique);
      setGroups(['All', ...names]);
      setStatus('Connected · ' + unique.length.toLocaleString() + ' channels');
    } catch (e) {
      setError('Could not load live channels. ' + (e?.message || 'Unknown error'));
      setStatus('Connection problem');
    } finally { setLoading(false); loadLock.current = false; }
  }, []);

  useEffect(() => { loadCatalog(); }, []);

  const groupCounts = useMemo(() => {
    const counts = new Map();
    for (const channel of channels) counts.set(channel.categoryName, (counts.get(channel.categoryName) || 0) + 1);
    return counts;
  }, [channels]);
  const filtered = useMemo(() => channels.filter(channel =>
    (selectedGroup === 'All' || channel.categoryName === selectedGroup) &&
    (!search || channel.name.toLowerCase().includes(search.toLowerCase()))
  ), [channels, selectedGroup, search]);

  const openChannel = channel => {
    setActive(channel);
    setStatus('Connecting · ' + channel.name);
    setMenuOpen(false);
    try { window.open(AD_URL, '_blank', 'noopener,noreferrer'); } catch {}
  };

  return <div className="app-shell zest-shell">
    <header className="topbar">
      <a className="brand zest-brand" href="/" aria-label="Zest home"><span className="brand-mark">Z</span><span>ZEST<span>LIVE</span></span></a>
      <nav className="desktop-nav"><button className="active"><Radio size={17}/> Live TV</button><span className="zest-live-pill"><i/> LIVE</span></nav>
      <div className="top-actions">
        <label className="searchbox"><Search size={17}/><input value={search} onChange={e => { setSearch(e.target.value); setVisibleLimit(250); }} placeholder="Search channels"/></label>
        <button className="mobile-menu" onClick={() => setMenuOpen(v => !v)} aria-label="Menu">{menuOpen ? <X/> : <Menu/>}</button>
      </div>
    </header>
    {menuOpen && <nav className="mobile-nav"><button onClick={() => setMenuOpen(false)}><Radio size={18}/> Live TV</button></nav>}
    <main className="page-content zest-content">
      <section className="zest-intro">
        <div><span className="eyebrow"><Wifi size={14}/> LIVE BROADCAST</span><h1>Watch live.<br/><em>Stay connected.</em></h1><p>Browse channels, join the live conversation and watch on your phone, tablet or desktop.</p></div>
        <div className="zest-intro-mark"><span>Z</span><small>LIVE STREAMING</small></div>
      </section>

      {adVisible && <div className="zest-ad" role="complementary" aria-label="Advertisement">
        <div><span>ADVERTISEMENT</span><strong>Discover more with Zest</strong><small>Sponsored placement</small></div>
        <a href={AD_URL} target="_blank" rel="noopener noreferrer">Open offer</a>
        <button onClick={() => setAdVisible(false)} aria-label="Close advertisement"><X size={15}/></button>
      </div>}

      <section className="zest-player-card">
        <div className="zest-player-heading"><div><span className="eyebrow"><i className="live-dot"/> ON AIR</span><h2>{active?.name || 'Choose a channel to start watching'}</h2><p>{active?.categoryName || 'Your live stream will appear here'}</p></div><div className="zest-viewer-badge"><Users size={15}/><span>{viewerCount}</span> watching</div></div>
        <div className="zest-video-wrap">
          {active ? <LivePlayer key={active.id} channel={active} p2pEnabled={p2pEnabled} p2pUpload={p2pUpload} onStatus={setStatus}/> :
            <div className="live-placeholder"><Radio size={48}/><h3>Ready when you are</h3><p>Select any channel from the list below.</p></div>}
        </div>
        <div className="zest-player-footer"><span role="status">{status}</span><div className="zest-player-tools">
          <label title="Enable optional HLS peer-assisted delivery"><input type="checkbox" checked={p2pEnabled} onChange={e => setP2pEnabled(e.target.checked)}/> P2P beta</label>
          {p2pEnabled && <label title="Allow this device to upload HLS segments"><input type="checkbox" checked={p2pUpload} onChange={e => setP2pUpload(e.target.checked)}/> Share upload</label>}
        </div><small className="zest-p2p-note">WebRTC may expose your public network IP to connected peers. P2P is optional.</small></div>
        {p2pEnabled && <p className="zest-privacy">P2P is optional and currently applies to HLS playback only. Connected peers may see your public network IP. Disable P2P for standard HTTP streaming.</p>}
      </section>

      {active && <ChatRoom channelId={active.id} title={active.name} onViewersChange={setViewerCount}/>}

      <div className="zest-ad-inline"><span>ADVERTISEMENT</span><a href={AD_URL} target="_blank" rel="noopener noreferrer">Sponsored · Explore this offer</a></div>

      <section className="zest-catalog">
        <div className="zest-catalog-title"><div><span className="eyebrow">CHANNEL GUIDE</span><h2>Live channels <small>{filtered.length.toLocaleString()}</small></h2></div><button className="icon-button" onClick={() => loadCatalog(true)} disabled={loading} aria-label="Refresh channels"><RefreshCw size={17} className={loading ? 'spin' : ''}/></button></div>
        <div className="zest-browser">
          <aside className="playlist-panel"><div className="zest-panel-title"><h3>PLAYLISTS</h3><span>{groups.length - 1}</span></div><div className="playlist-list">{groups.map(group => <button key={group} className={selectedGroup === group ? 'selected-group' : ''} onClick={() => { setSelectedGroup(group); setVisibleLimit(250); }}><span>{group === 'All' ? 'All channels' : group}</span><small>{group === 'All' ? channels.length : (groupCounts.get(group) || 0)}</small></button>)}</div></aside>
          <aside className="channel-panel channel-panel-browser"><div className="zest-panel-title"><h3>CHANNELS</h3><span>{filtered.length}</span></div><div className="channel-search-wrap"><label className="channel-search"><Search size={16}/><input value={search} onChange={e => { setSearch(e.target.value); setVisibleLimit(250); }} placeholder="Search in this playlist"/></label></div><div className="channel-list">{filtered.slice(0, 500).map(channel => <button key={channel.id} className={active?.id === channel.id ? 'selected-channel' : ''} onClick={() => openChannel(channel)}><span className="channel-logo">{channel.logo ? <img src={channel.logo} loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.style.display = 'none'; }}/> : <Radio size={18}/>}</span><span>{channel.name}<small>{channel.categoryName}</small></span><Play size={15}/></button>)}{filtered.length > visibleLimit && <button className="outline-button channel-more" onClick={() => setVisibleLimit(value => value + 250)}>Show more channels ({filtered.length - visibleLimit} remaining)</button>}</div></aside>
        </div>
        {loading && <div className="loading"><span className="spin">◌</span> Loading {progress.loaded.toLocaleString()} / {progress.total.toLocaleString()} channels…</div>}
        {error && <div className="notice"><ShieldCheck size={17}/><span>{error}</span><button className="outline-button" onClick={() => loadCatalog(true)}>Retry</button></div>}
      </section>
      <footer className="zest-footer"><strong>ZEST LIVE</strong><span>Independent live streaming test · Playback quality may vary by channel and network.</span></footer>
    </main>
  </div>;
}
