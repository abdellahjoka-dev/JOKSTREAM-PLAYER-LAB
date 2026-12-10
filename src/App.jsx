import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Play, RefreshCw, Menu, X, Tv,
  Wifi, ShieldCheck, ChevronRight, ChevronLeft, Signal, ListFilter,
  Globe2, RadioTower, Clock3, MonitorPlay, ArrowUpDown
} from 'lucide-react';
import LivePlayer from './components/LivePlayer.jsx';
import LiveStats from './components/LiveStats.jsx';

const PAGE_SIZE = 250;
const PLAYLIST_ORDER = ['All channels', 'News', 'Sports', 'Countries', 'Other'];
const OTT_RE = /netflix|amazon prime|prime video|disney\+?|hbo|max originals|apple tv|paramount|peacock|crunchyroll|vod|movie|movies|series|cinema/i;
const NEWS_RE = /news|cnn|fox news|msnbc|abc news|cbs news|nbc news|sky news|bbc news|newsmax|bloomberg|cnbc|al jazeera|al arabiya|france 24|france24|euronews|dw news|deutsche welle|sky news arabia|arab news|times now|ndtv|india today/i;
const SPORTS_RE = /sport|espn|fox sports|sky sports|bein|dazn|tnt sports|eurosport|f1|formula 1|nfl|nba|mlb|nhl|ufc|wwe|cricket|tennis|golf|motorsport/i;
function cleanLabel(value) {
  return String(value || '')
    .replace(/\b(?:24\s*\/\s*7|24\s*x\s*7|24\s*-\s*7|24\s*hours?(?:\s*a\s*day)?)\b/gi, '')
    .replace(/[|•]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-–—\s]+|[-–—\s]+$/g, '')
    .trim();
}
function playlistFor(channel) {
  const value = (channel.name + ' ' + channel.categoryName).toLowerCase();
  if (OTT_RE.test(value)) return 'Other';
  if (NEWS_RE.test(value)) return 'News';
  if (SPORTS_RE.test(value)) return 'Sports';
  return 'Countries';
}
function placeholderLogo(name) {
  const initials = String(name || 'TV').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase() || 'TV';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="22" fill="#17191e"/><rect x="4" y="4" width="120" height="120" rx="19" fill="none" stroke="#c49a37" stroke-width="3"/><text x="64" y="76" text-anchor="middle" font-family="Arial,sans-serif" font-size="42" font-weight="700" fill="#f2d16d">' + initials.replace(/[^A-Z0-9]/g, '') + '</text></svg>';
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
}
function fallbackLogo(name) {
  const value = String(name || '').toLowerCase();
  const brands = [
    [/\bcnn\b/, 'cnn.com'], [/\bbbc\b/, 'bbc.com'], [/\bsky\b/, 'sky.com'],
    [/\bfox news\b/, 'foxnews.com'], [/\bmsnbc\b/, 'msnbc.com'], [/\babc\b/, 'abc.com'],
    [/\bcbs\b/, 'cbs.com'], [/\bnbc\b/, 'nbc.com'], [/\bespn\b/, 'espn.com'],
    [/\bbein\b/, 'bein.com'], [/\b(al jazeera|aljazeera)\b/, 'aljazeera.com'],
    [/\bfrance ?24\b/, 'france24.com'], [/\beuronews\b/, 'euronews.com'],
    [/\bbloomberg\b/, 'bloomberg.com'], [/\bcnbc\b/, 'cnbc.com'],
    [/\b(dw news|deutsche welle)\b/, 'dw.com'], [/\bnewsmax\b/, 'newsmax.com']
  ];
  const match = brands.find(([pattern]) => pattern.test(value));
  return match ? 'https://www.google.com/s2/favicons?domain=' + match[1] + '&sz=128' : placeholderLogo(name);
}
function featuredRank(channel) {
  const name = channel.name.toLowerCase();
  const featured = ['bbc news', 'cnn', 'sky news', 'al jazeera', 'france 24', 'fox news', 'bloomberg', 'cnbc', 'espn', 'bein sports', 'sky sports', 'tnt sports', 'dazn', 'eurosport', 'fox sports', 'formula 1'];
  const index = featured.findIndex(item => name.includes(item));
  return index < 0 ? 99 : index;
}
function compareFeatured(a, b) {
  const tier = PLAYLIST_ORDER.indexOf(playlistFor(a)) - PLAYLIST_ORDER.indexOf(playlistFor(b));
  return tier || featuredRank(a) - featuredRank(b) || a.name.localeCompare(b.name);
}
const VISIBLE_STEP = 120;
const ADULT = /(adult|xxx|porn|porno|erotic|erotica|playboy|brazzers|hustler|dorcel|penthouse|18\\s*\\+|للكبار|للبالغين|اباحي|إباحي|بورنو|بورن|سكس|جنسي|جنسية|عري)/i;

async function getJson(path, timeout = 90000) {
  const response = await fetch(path, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail || body.error || 'HTTP ' + response.status);
  return body;
}

function focusByDirection(event) {
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
  const current = target?.closest?.('button,a,[tabindex="0"]') || document.activeElement;
  const nodes = [...document.querySelectorAll('button:not(:disabled),a[href],[tabindex="0"]')]
    .filter(node => node.getClientRects().length && !node.hasAttribute('disabled'));
  if (!nodes.length) return;
  const origin = current?.getBoundingClientRect?.();
  if (!origin) { nodes[0]?.focus(); return; }
  const cx = origin.left + origin.width / 2;
  const cy = origin.top + origin.height / 2;
  const candidates = nodes.filter(node => node !== current).map(node => {
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const dx = x - cx, dy = y - cy;
    const forward = event.key === 'ArrowRight' ? dx > 4
      : event.key === 'ArrowLeft' ? dx < -4
      : event.key === 'ArrowDown' ? dy > 4 : dy < -4;
    if (!forward) return null;
    const primary = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? Math.abs(dx) : Math.abs(dy);
    const cross = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? Math.abs(dy) : Math.abs(dx);
    return { node, score: primary + cross * 1.8 };
  }).filter(Boolean).sort((a,b) => a.score - b.score);
  if (candidates[0]) { event.preventDefault(); candidates[0].node.focus(); }
}

export default function App() {
  const [channels, setChannels] = useState([]);
  const groups = useMemo(() => {
    const hasNews = channels.some(channel => playlistFor(channel) === 'News');
    const hasSports = channels.some(channel => playlistFor(channel) === 'Sports');
    const countryGroups = [...new Set(channels.filter(channel => playlistFor(channel) === 'Countries').map(channel => channel.categoryName).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const hasOther = channels.some(channel => playlistFor(channel) === 'Other');
    return ['All channels', ...(hasNews ? ['News'] : []), ...(hasSports ? ['Sports'] : []), ...countryGroups, ...(hasOther ? ['Other'] : [])];
  }, [channels]);
  const [selectedGroup, setSelectedGroup] = useState('All channels');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Ready to connect');
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [watching, setWatching] = useState(false);
  const p2pConsent = true; // Automatic background P2P; no viewer setup required.
  const [p2pActivated, setP2pActivated] = useState(false);
  const [networkStrong, setNetworkStrong] = useState(false);
  const analyticsContextRef = useRef({ channelId: null, sessionId: null, watching: false });
  const lastAnalyticsStatusRef = useRef('');
  const recoveryPendingRef = useRef(false);
  const [visibleLimit, setVisibleLimit] = useState(VISIBLE_STEP);
  const [sortMode, setSortMode] = useState('featured');
  const loadLock = useRef(false);
  const playerRef = useRef(null);

  useEffect(() => {
    const handler = event => focusByDirection(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const update = () => setNetworkStrong(Boolean(connection && !connection.saveData && (Number(connection.downlink) >= 6 || connection.effectiveType === '4g')));
    update();
    connection?.addEventListener?.('change', update);
    return () => connection?.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    setP2pActivated(false);
    setWatching(false);
    setViewerCount(0);
    analyticsContextRef.current = { channelId: active?.id ? String(active.id) : null, sessionId: null, watching: false };
    lastAnalyticsStatusRef.current = '';
    recoveryPendingRef.current = false;
  }, [active?.id]);

  useEffect(() => {
    setP2pActivated(viewerCount >= 3 || (viewerCount >= 2 && networkStrong));
  }, [viewerCount, networkStrong]);

  const getAnalyticsSessionId = () => {
    try { return crypto.randomUUID().replace(/-/g, ''); }
    catch { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
  };

  useEffect(() => {
    if (!active?.id || !watching) return undefined;
    let alive = true;
    const sessionId = getAnalyticsSessionId();
    analyticsContextRef.current = { channelId: String(active.id), sessionId, watching: true };
    const sendPresence = async action => {
      try {
        const response = await fetch('/api/analytics/presence', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, channelId: String(active.id), action })
        });
        const data = await response.json();
        if (alive && data.ok) setViewerCount(Number(data.viewers) || 0);
      } catch {}
    };
    const sendEvent = (type, value = 0) => fetch('/api/analytics/event', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, channelId: String(active.id), type, value })
    }).catch(() => {});
    sendPresence('join');
    const heartbeat = setInterval(() => { sendPresence('heartbeat'); sendEvent('watch_tick', 30); }, 30000);
    const pagehide = () => {
      try {
        const payload = new Blob([JSON.stringify({ sessionId, channelId: String(active.id), action: 'leave' })], { type: 'application/json' });
        navigator.sendBeacon('/api/analytics/presence', payload);
      } catch {}
    };
    window.addEventListener('pagehide', pagehide);
    return () => {
      alive = false;
      clearInterval(heartbeat);
      window.removeEventListener('pagehide', pagehide);
      analyticsContextRef.current.watching = false;
      fetch('/api/analytics/presence', {
        method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, channelId: String(active.id), action: 'leave' })
      }).catch(() => {});
    };
  }, [active?.id, watching]);

  const recordP2PEvent = useCallback(type => {
    const context = analyticsContextRef.current;
    if (!context.channelId || !context.sessionId || !context.watching) return;
    fetch('/api/analytics/event', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: context.sessionId, channelId: context.channelId, type })
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const context = analyticsContextRef.current;
    if (!active?.id || !watching || !context.sessionId) return;
    let type = null;
    if (/Buffering|stalled|buffer stalled/i.test(status)) type = 'stall';
    else if (/HLS network issue/i.test(status)) type = 'network_error';
    else if (/HLS connection interrupted|Video playback error/i.test(status)) type = 'hls_error';
    else if (/reconnecting in|Recovering media/i.test(status)) type = 'recovery_attempt';
    else if (/connection stable/i.test(status) && recoveryPendingRef.current) type = 'recovery_success';
    if (type && lastAnalyticsStatusRef.current !== status) {
      if (type === 'recovery_success') recoveryPendingRef.current = false;
      else recoveryPendingRef.current = true;
      fetch('/api/analytics/event', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: context.sessionId, channelId: String(active.id), type })
      }).catch(() => {});
    }
    lastAnalyticsStatusRef.current = status;
  }, [status, active?.id, watching]);

  const p2pSupported = !/iPhone|iPad|iPod/i.test(navigator.userAgent);
  const p2pEnabled = p2pActivated && p2pSupported;



  const loadCatalog = useCallback(async (force = false) => {
    if (loadLock.current) return;
    loadLock.current = true;
    setLoading(true);
    setError('');
    setStatus('Connecting to channel service…');
    try {
      const first = await getJson('/api/live/catalog?page=1&limit=' + PAGE_SIZE + (force ? '&refresh=1' : ''), 90000);
      if (!Array.isArray(first.items)) throw new Error('The catalogue response is incomplete.');
      const totalPages = Math.max(1, Number(first.pages || 1));
      const rows = first.items.slice();
      setProgress({ loaded: rows.length, total: Number(first.total || rows.length) });
      const categories = Array.isArray(first.categories) ? first.categories : [];
      const categoryMap = new Map(categories.map(item => [
        String(item.category_id ?? item.categoryId ?? ''),
        item.category_name || item.name || 'Other'
      ]));
      for (let start = 2; start <= totalPages; start += 3) {
        const batchPages = [];
        for (let page = start; page < Math.min(start + 3, totalPages + 1); page += 1) batchPages.push(page);
        const batch = await Promise.all(batchPages.map(page => getJson('/api/live/catalog?page=' + page + '&limit=' + PAGE_SIZE)));
        for (const result of batch) {
          if (!Array.isArray(result.items)) throw new Error('A catalogue page could not be loaded.');
          rows.push(...result.items);
          setProgress({ loaded: rows.length, total: Number(first.total || rows.length) });
        }
      }
      const normalized = rows.map(row => {
        const categoryId = String(row.category_id ?? row.categoryId ?? '');
        const name = cleanLabel(row.name || row.title || 'Channel') || 'Channel';
        const categoryName = cleanLabel(row.category_name || row.categoryName || categoryMap.get(categoryId) || 'Other') || 'Other';
        const rawLogo = String(row.stream_icon || row.streamIcon || row.stream_icon_url || row.logo || row.icon || '').trim();
        const logo = rawLogo.startsWith('//')
          ? 'https:' + rawLogo
          : /^http:\/\//i.test(rawLogo)
            ? 'https://jalokaahmed.vistora-edge.workers.dev/public/logo?url=' + encodeURIComponent(rawLogo)
            : (/^https:\/\//i.test(rawLogo) || /^data:image\//i.test(rawLogo) ? rawLogo : '');
        return { id: String(row.stream_id ?? row.id ?? row.streamId ?? ''), name, categoryId, categoryName, logo: logo || fallbackLogo(name) };
      }).filter(row => row.id && !ADULT.test([row.name, row.categoryName].join(' ')));
      const unique = [...new Map(normalized.map(row => [row.id, row])).values()]
        .sort((a,b) => a.categoryName.localeCompare(b.categoryName) || a.name.localeCompare(b.name));
      setChannels(unique);
      setSelectedGroup(current => ['All channels', 'News', 'Sports', 'Other'].includes(current) || unique.some(channel => channel.categoryName === current) ? current : 'All channels');
      setStatus('Connected · ' + unique.length.toLocaleString() + ' channels available');
    } catch (exception) {
      const reason = exception?.message || 'Unknown connection error';
      setError(reason);
      setStatus('Catalogue connection needs attention');
    } finally {
      setLoading(false);
      loadLock.current = false;
    }
  }, []);

  useEffect(() => { loadCatalog(); }, [loadCatalog]);

  const counts = useMemo(() => {
    const map = new Map();
    for (const group of groups) {
      map.set(group, group === 'All channels'
        ? channels.length
        : group === 'News' || group === 'Sports' || group === 'Other'
          ? channels.filter(channel => playlistFor(channel) === group).length
          : channels.filter(channel => channel.categoryName === group && playlistFor(channel) === 'Countries').length);
    }
    return map;
  }, [channels, groups]);

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const result = channels.filter(channel => {
      const matchesGroup = selectedGroup === 'All channels'
        ? true
        : selectedGroup === 'News' || selectedGroup === 'Sports' || selectedGroup === 'Other'
          ? playlistFor(channel) === selectedGroup
          : channel.categoryName === selectedGroup && playlistFor(channel) === 'Countries';
      return matchesGroup && (!query || channel.name.toLocaleLowerCase().includes(query));
    });
    return result.sort((a,b) => sortMode === 'za'
      ? b.name.localeCompare(a.name)
      : sortMode === 'az'
        ? a.name.localeCompare(b.name)
        : compareFeatured(a,b));
  }, [channels, selectedGroup, search, sortMode]);

  const selectChannel = channel => {
    setActive(channel);
    setStatus('Preparing ' + channel.name + '…');
    setViewerCount(0);
    setWatching(false);
    setP2pActivated(false);
    // Always bring the selected stream into view on phones, desktops and TV browsers.
    window.setTimeout(() => {
      playerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const selectGroup = group => {
    setSelectedGroup(group);
    setVisibleLimit(VISIBLE_STEP);
  };

  return <div className="zest-app">
    <header className="site-header">
      <a className="brand-lockup" href="/" aria-label="Zest home">
        <span className="brand-symbol">Z</span>
        <span className="brand-name">VISTORA<span>LIVE</span></span>
      </a>
      <nav className={'main-nav ' + (menuOpen ? 'is-open' : '')} aria-label="Main navigation">
        <a className="nav-active" href="#live"><MonitorPlay size={17}/> Live television</a>
        <span className="nav-live"><i/> ON AIR</span>
      </nav>
      <div className="header-tools">
        <label className="global-search"><Search size={17}/><input aria-label="Search channels" value={search} onChange={event => { setSearch(event.target.value); setVisibleLimit(VISIBLE_STEP); }} placeholder="Find a channel"/></label>
        <span className="connection-indicator"><i/><span>LIVE SERVICE</span></span>
        <button className="mobile-menu" onClick={() => setMenuOpen(value => !value)} aria-label="Toggle menu">{menuOpen ? <X/> : <Menu/>}</button>
      </div>
    </header>

    <main className="main-content" id="live">
      <section className="player-section" ref={playerRef}>
        <div className="section-heading player-heading">
          <div><div className="section-overline"><span className="live-pulse"/> NOW PLAYING</div><h2>{active?.name || 'Choose your channel'}</h2><p>{active?.categoryName || 'Your selected live stream will appear here'}</p></div>
          <div className="player-heading-right">
            
            <span className="secure-pill"><ShieldCheck size={14}/> PRIVATE SOURCE</span>
          </div>
        </div>
        <div className="player-frame">
          <LivePlayer key={active?.id || 'idle'} channel={active} p2pEnabled={p2pEnabled} p2pConsent={p2pConsent} onP2PEvent={recordP2PEvent} onPlaybackChange={setWatching} onStatus={setStatus}/>
        </div>
        <div className="player-statusbar"><span className="status-dot"/><span>{status}</span><span className="status-spacer"/><span className="player-hint">{viewerCount} watching this channel · {p2pEnabled ? 'Smart P2P ready' : 'Standard HLS delivery'}</span></div>
      </section>

      <section className="channel-guide">
        <div className="guide-heading">
          <div><div className="section-overline">EXPLORE THE LINEUP</div><h2>Channel guide <span>{filtered.length.toLocaleString()}</span></h2><p>Browse playlists and choose a channel to watch.</p></div>
          <div className="guide-actions">
            <label className="sort-control"><ArrowUpDown size={15}/><select aria-label="Sort channels" value={sortMode} onChange={event => setSortMode(event.target.value)}><option value="featured">Featured first</option><option value="az">A to Z</option><option value="za">Z to A</option></select></label>
            <button className="refresh-button" onClick={() => loadCatalog(true)} disabled={loading} aria-label="Refresh channel list"><RefreshCw size={16} className={loading ? 'spin' : ''}/><span>Refresh</span></button>
          </div>
        </div>

        <div className="guide-panels">
          <aside className="playlist-card">
            <div className="panel-heading"><div><ListFilter size={16}/><h3>PLAYLISTS</h3></div><span>{Math.max(0,groups.length - 1).toLocaleString()}</span></div>
            <div className="playlist-scroll">
              {groups.map(group => <button key={group} className={'playlist-row ' + (selectedGroup === group ? 'is-selected' : '')} onClick={() => selectGroup(group)}>
                <span className="playlist-icon"><Tv size={15}/></span><span className="playlist-name">{group}</span><small>{group === 'All channels' ? channels.length : (counts.get(group) || 0)}</small>
              </button>)}
              {!groups.length && !loading && <div className="panel-empty">Channel groups will appear here.</div>}
            </div>
          </aside>

          <section className="channels-card">
            <div className="panel-heading"><div><Signal size={16}/><h3>CHANNELS</h3></div><span>{filtered.length.toLocaleString()}</span></div>
            <div className="channel-toolbar">
              <label className="channel-search"><Search size={15}/><input value={search} onChange={event => { setSearch(event.target.value); setVisibleLimit(VISIBLE_STEP); }} placeholder="Search this playlist" aria-label="Search in selected playlist"/></label>
              <span className="channel-count">{Math.min(visibleLimit,filtered.length)} / {filtered.length}</span>
            </div>
            <div className="channel-grid">
              {filtered.slice(0, visibleLimit).map((channel,index) => <button key={channel.id} className={'channel-tile ' + (active?.id === channel.id ? 'is-active' : '')} onClick={() => selectChannel(channel)} aria-label={'Watch ' + channel.name}>
                <span className="channel-logo"><img src={channel.logo || fallbackLogo(channel.name)} loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.onerror = null; event.currentTarget.src = placeholderLogo(channel.name); }}/></span>
                <span className="channel-info"><strong>{channel.name}</strong><small>{channel.categoryName}</small></span>
                <span className="tile-play"><Play size={14} fill="currentColor"/></span>
              </button>)}
              {!filtered.length && !loading && <div className="panel-empty wide">No channels match this search.</div>}
            </div>
            {filtered.length > visibleLimit && <button className="load-more" onClick={() => setVisibleLimit(value => value + VISIBLE_STEP)}>Load {Math.min(VISIBLE_STEP,filtered.length-visibleLimit)} more channels <ChevronDownIcon/></button>}
          </section>
        </div>
        {loading && <div className="catalog-progress"><span className="progress-spinner"/><span>Loading channel catalogue · {progress.loaded.toLocaleString()} / {progress.total.toLocaleString()}</span></div>}
        {error && <div className="catalog-error"><ShieldCheck size={18}/><div><strong>Channels could not be refreshed</strong><span>{error}</span></div><button onClick={() => loadCatalog(true)}>Try again</button></div>}
      </section>

      <footer className="site-footer"><div className="footer-brand"><span className="brand-symbol">Z</span><strong>VISTORA LIVE</strong></div><span>Independent live streaming experience · Channel availability depends on the source and your network.</span><LiveStats channels={channels}/><span className="footer-status"><i/> SERVICE READY</span></footer>
    </main>
  </div>;
}

function ChevronDownIcon(){ return <ChevronRight size={16} className="rotate-down"/>; }
