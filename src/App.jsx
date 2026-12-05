import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Play, RefreshCw, Users, MessageCircle, Menu, X, Tv,
  Wifi, ShieldCheck, ChevronRight, ChevronLeft, Signal, ListFilter,
  Globe2, RadioTower, Clock3, MonitorPlay, ArrowUpDown
} from 'lucide-react';
import LivePlayer from './components/LivePlayer.jsx';
import ChatRoom from './components/ChatRoom.jsx';

const PAGE_SIZE = 500;
const PLAYLIST_ORDER = ['All channels', 'USA News', 'US & UK', 'Sports', 'Countries', 'Other'];
const OTT_RE = /netflix|amazon prime|prime video|disney\\+?|hbo|max originals|apple tv|paramount|peacock|crunchyroll|vod|movie|movies|series|cinema/i;
const NEWS_RE = /news|cnn|fox news|msnbc|abc news|cbs news|nbc news|sky news|bbc news|newsmax|bloomberg|cnbc|al jazeera english/i;
const US_NEWS_RE = /cnn|fox news|msnbc|abc news|cbs news|nbc news|newsmax|bloomberg|cnbc|usa|united states|america/i;
const ENGLISH_RE = /bbc|sky|itv|channel 4|channel 5|uk|united kingdom|british|usa|us tv|american|abc|cbs|nbc|fox|pbs|pluto/i;
const SPORTS_RE = /sport|espn|fox sports|sky sports|bein|dazn|tnt sports|eurosport|f1|formula 1|nfl|nba|mlb|nhl|ufc|wwe/i;
function playlistFor(channel) {
  const value = (channel.name + ' ' + channel.categoryName).toLowerCase();
  if (OTT_RE.test(value)) return 'Other';
  if (NEWS_RE.test(value)) return US_NEWS_RE.test(value) ? 'USA News' : 'US & UK';
  if (ENGLISH_RE.test(value)) return 'US & UK';
  if (SPORTS_RE.test(value)) return 'Sports';
  return 'Countries';
}
function featuredRank(channel) {
  const name = channel.name.toLowerCase();
  const featured = ['sky news', 'bbc news', 'cnn', 'fox news', 'bbc one', 'bbc two', 'sky showcase', 'itv1', 'abc', 'nbc', 'cbs', 'espn'];
  const index = featured.findIndex(item => name.includes(item));
  return index < 0 ? 99 : index;
}
function compareFeatured(a, b) {
  const tier = PLAYLIST_ORDER.indexOf(playlistFor(a)) - PLAYLIST_ORDER.indexOf(playlistFor(b));
  return tier || featuredRank(a) - featuredRank(b) || a.name.localeCompare(b.name);
}
const VISIBLE_STEP = 120;
const AD_URL = 'https://asiafilm.org/4/a1fe867df81b1ed0dba6d915dd30c1d2';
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
  const groups = PLAYLIST_ORDER;
  const [selectedGroup, setSelectedGroup] = useState('All channels');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Ready to connect');
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(VISIBLE_STEP);
  const [sortMode, setSortMode] = useState('featured');
  const [adVisible, setAdVisible] = useState(true);
  const loadLock = useRef(false);
  const playerRef = useRef(null);

  useEffect(() => {
    const handler = event => focusByDirection(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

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
        return {
          id: String(row.stream_id ?? row.id ?? row.streamId ?? ''),
          name: String(row.name || row.title || 'Channel'),
          categoryId,
          categoryName: row.category_name || row.categoryName || categoryMap.get(categoryId) || 'Other',
          logo: row.stream_icon || row.streamIcon || row.logo || ''
        };
      }).filter(row => row.id && !ADULT.test([row.name, row.categoryName].join(' ')));
      const unique = [...new Map(normalized.map(row => [row.id, row])).values()]
        .sort((a,b) => a.categoryName.localeCompare(b.categoryName) || a.name.localeCompare(b.name));
      const categoryNames = [...new Set(unique.map(row => row.categoryName).filter(Boolean))]
        .sort((a,b) => a.localeCompare(b));
      setChannels(unique);
      setGroups(['All channels', ...categoryNames]);
      setSelectedGroup(current => current === 'All channels' || categoryNames.includes(current) ? current : 'All channels');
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
    for (const channel of channels) { const key = playlistFor(channel); map.set(key, (map.get(key) || 0) + 1); }
    return map;
  }, [channels]);

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const result = channels.filter(channel =>
      (selectedGroup === 'All channels' || playlistFor(channel) === selectedGroup) &&
      (!query || channel.name.toLocaleLowerCase().includes(query))
    );
    return result.sort((a,b) => sortMode === 'za'
      ? b.name.localeCompare(a.name)
      : a.name.localeCompare(b.name));
  }, [channels, selectedGroup, search, sortMode]);

  const selectChannel = channel => {
    setActive(channel);
    setStatus('Preparing ' + channel.name + '…');
    setViewerCount(0);
    if (window.matchMedia('(max-width: 760px)').matches) {
      window.setTimeout(() => playerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    }
  };

  const selectGroup = group => {
    setSelectedGroup(group);
    setVisibleLimit(VISIBLE_STEP);
  };

  return <div className="zest-app">
    <header className="site-header">
      <a className="brand-lockup" href="/" aria-label="Zest home">
        <span className="brand-symbol">Z</span>
        <span className="brand-name">ZEST<span>LIVE</span></span>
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
      <section className="welcome-band">
        <div className="welcome-copy">
          <div className="kicker"><span className="kicker-line"/> THE LIVE EXPERIENCE</div>
          <h1>Every moment.<br/><em>One destination.</em></h1>
          <p>Discover live channels and settle into the action, wherever you watch.</p>
          <div className="welcome-meta"><span><ShieldCheck size={15}/> No account required</span><span><Wifi size={15}/> Adaptive playback</span><span><Globe2 size={15}/> Multi-device ready</span></div>
        </div>
        <div className="welcome-art" aria-hidden="true">
          <div className="art-ring ring-one"/><div className="art-ring ring-two"/><div className="art-ring ring-three"/>
          <div className="art-core"><RadioTower size={42}/><b>Z</b><small>LIVE SIGNAL</small></div>
          <span className="art-caption">STREAM WITHOUT LIMITS</span>
        </div>
      </section>

      {adVisible && <aside className="sponsor-strip">
        <div className="sponsor-label">SPONSORED</div>
        <div className="sponsor-copy"><strong>Discover more entertainment</strong><span>Featured partner placement</span></div>
        <a href={AD_URL} target="_blank" rel="noopener noreferrer">Explore offer <ChevronRight size={15}/></a>
        <button onClick={() => setAdVisible(false)} aria-label="Dismiss sponsored placement"><X size={15}/></button>
      </aside>}

      <section className="player-section" ref={playerRef}>
        <div className="section-heading player-heading">
          <div><div className="section-overline"><span className="live-pulse"/> NOW PLAYING</div><h2>{active?.name || 'Choose your channel'}</h2><p>{active?.categoryName || 'Your selected live stream will appear here'}</p></div>
          <div className="player-heading-right">
            <span className="viewer-pill"><Users size={15}/>{viewerCount.toLocaleString()} watching</span>
            <span className="secure-pill"><ShieldCheck size={14}/> PRIVATE SOURCE</span>
          </div>
        </div>
        <div className="player-frame">
          <LivePlayer key={active?.id || 'idle'} channel={active} p2pEnabled={false} p2pUpload={false} onStatus={setStatus}/>
        </div>
        <div className="player-statusbar"><span className="status-dot"/><span>{status}</span><span className="status-spacer"/><span className="player-hint">Use the player controls for sound and full screen</span></div>
      </section>

      <section className="chat-section">
        {active ? <ChatRoom channelId={active.id} title={active.name} onViewersChange={setViewerCount}/> :
          <div className="chat-placeholder"><MessageCircle size={18}/><span>Live chat becomes available when you select a channel.</span></div>}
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
            <div className="panel-heading"><div><ListFilter size={16}/><h3>PLAYLISTS</h3></div><span>{Math.max(0,groups.length - 1)}</span></div>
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
                <span className="channel-logo">{channel.logo ? <img src={channel.logo} loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = 'none'; }}/> : <Tv size={20}/>}</span>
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

      <footer className="site-footer"><div className="footer-brand"><span className="brand-symbol">Z</span><strong>ZEST LIVE</strong></div><span>Independent live streaming experience · Channel availability depends on the source and your network.</span><span className="footer-status"><i/> SERVICE READY</span></footer>
    </main>
  </div>;
}

function ChevronDownIcon(){ return <ChevronRight size={16} className="rotate-down"/>; }
