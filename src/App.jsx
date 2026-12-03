import React, { useEffect, useMemo, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import Hls from 'hls.js';
import './Lab.css';

const EDGE = ''; // Same-origin proxy; gateway credentials stay server-side.
const MAX_VISIBLE = 700;

async function api(path) {
  const response = await fetch(EDGE + path, { cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Gateway HTTP ' + response.status);
  return response.json();
}

// Xtream stream_type describes the media category (usually "live"), not a file extension.
// Only trust container_extension when it is a real extension; otherwise use TS.
function extensionOf(channel, forced = '') {
  if (forced) return forced;
  const candidate = String(channel.container_extension || '').replace(/^\./, '').toLowerCase();
  return /^[a-z0-9]{2,8}$/.test(candidate) ? candidate : 'ts';
}

const now = () => new Date().toLocaleTimeString();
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
  const [channels, setChannels] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selected, setSelected] = useState(null);
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState('idle');
  const [status, setStatus] = useState('Connecting to Provider Gateway…');
  const [loading, setLoading] = useState(true);
  const [logs, setLogs] = useState([]);
  const [metrics, setMetrics] = useState(emptyMetrics);
  const [session, setSession] = useState({ plays: 0, errors: 0, stalls: 0, startedAt: '—' });
  const [lastUpdated, setLastUpdated] = useState('—');
  const [busy, setBusy] = useState(false);

  const log = (message, level = 'info') => {
    const entry = { time: now(), message, level };
    setLogs(previous => [entry, ...previous].slice(0, 100));
  };

  const stop = () => {
    generation.current += 1;
    try { engineRef.current?.destroy(); } catch {}
    engineRef.current = null;
    const video = videoRef.current;
    if (video) {
      try { video.pause(); } catch {}
      video.removeAttribute('src');
      video.load();
    }
  };

  useEffect(() => {
    loadCatalog();
    return () => { try { engineRef.current?.destroy(); } catch {} };
  }, []);

  async function loadCatalog() {
    setLoading(true);
    setStatus('Loading live catalogue from Provider Gateway…');
    log('CATALOG REQUEST started');
    try {
      const [catData, streamData] = await Promise.all([
        api('/api/live/categories'),
        api('/api/live/streams')
      ]);
      if (!Array.isArray(streamData)) throw new Error(streamData?.error || 'Invalid live streams response');
      setCategories(Array.isArray(catData) ? catData : []);
      setChannels(streamData);
      setLastUpdated(now());
      setStatus('Catalogue ready · ' + streamData.length.toLocaleString() + ' live channels');
      log('CATALOG LOADED · ' + streamData.length + ' live channels · ' + (Array.isArray(catData) ? catData.length : 0) + ' categories');
    } catch (error) {
      setStatus('Catalogue error · ' + (error?.message || error));
      log('CATALOG ERROR · ' + (error?.message || error), 'error');
    } finally {
      setLoading(false);
    }
  }

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return channels.filter(channel =>
      (category === 'all' || String(channel.category_id) === String(category)) &&
      (!term || [channel.name, channel.stream_id, channel.category_name].some(value => String(value || '').toLowerCase().includes(term)))
    );
  }, [channels, category, search]);

  function updateVideoMetrics() {
    const video = videoRef.current;
    if (!video) return;
    const ahead = video.buffered.length
      ? Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime) : 0;
    setMetrics(previous => ({
      ...previous,
      buffer: ahead.toFixed(1) + ' s',
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime.toFixed(1) + ' s' : '—',
      resolution: video.videoWidth && video.videoHeight ? video.videoWidth + ' × ' + video.videoHeight : previous.resolution,
      readyState: ['Nothing', 'Metadata', 'Current data', 'Future data', 'Enough data'][video.readyState] || String(video.readyState),
      currentSrc: video.currentSrc ? new URL(video.currentSrc).pathname : '—'
    }));
  }

  async function play(channel, requestedMode = 'mpegts') {
    if (!channel) return;
    stop();
    const currentGeneration = generation.current;
    selectedRef.current = channel;
    modeRef.current = requestedMode;
    setSelected(channel);
    setMode(requestedMode);
    setBusy(true);
    startedAt.current = performance.now();
    const ext = extensionOf(channel, requestedMode === 'hls' ? 'm3u8' : '');
    const sourcePath = '/stream/' + encodeURIComponent(String(channel.stream_id)) + '.' + ext;
    // mpegts.js may fetch from its dedicated Web Worker, where a root-relative
    // URL has no base. Resolve it in the page before passing it to either engine.
    const source = new URL(sourcePath, window.location.origin).href;
    sourceRef.current = sourcePath;
    setMetrics({ ...emptyMetrics(), firstFrame: 'Waiting…', protocol: requestedMode.toUpperCase() });
    setSession(previous => ({ ...previous, plays: previous.plays + 1, startedAt: now() }));
    setStatus('Starting ' + requestedMode.toUpperCase() + ' · ' + (channel.name || channel.stream_id));
    log('PLAY REQUEST · channel=' + channel.stream_id + ' · mode=' + requestedMode.toUpperCase() + ' · extension=' + ext);
    const video = videoRef.current;

    try {
      if (requestedMode === 'hls') {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            maxBufferLength: 30, maxMaxBufferLength: 60
          });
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
            log('HLS ERROR · ' + data.type + ' / ' + data.details + (data.response?.code ? ' · HTTP ' + data.response.code : ''), data.fatal ? 'error' : 'warn');
            if (data.fatal) {
              setSession(previous => ({ ...previous, errors: previous.errors + 1 }));
              setStatus('HLS error · ' + data.details + (data.response?.code ? ' · HTTP ' + data.response.code : ''));
            }
          });
          hls.loadSource(source);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = source;
        } else {
          throw new Error('HLS is not supported by this browser');
        }
      } else {
        if (!mpegts.isSupported()) throw new Error('MSE / MPEG-TS playback is not supported by this browser');
        const player = mpegts.createPlayer(
          { type: 'mpegts', isLive: true, url: source },
          {
            enableWorker: true, enableStashBuffer: true, stashInitialSize: 384 * 1024,
            lazyLoad: false, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 12,
            liveBufferLatencyMinRemain: 3, autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 45, autoCleanupMinBackwardDuration: 15
          }
        );
        engineRef.current = player;
        player.on(mpegts.Events.ERROR, (type, detail, info) => {
          const message = [type, detail, info?.code, info?.msg].filter(Boolean).join(' / ');
          log('MPEGTS ERROR · ' + message, 'error');
          setSession(previous => ({ ...previous, errors: previous.errors + 1 }));
          setStatus('MPEG-TS error · ' + message);
        });
        player.on(mpegts.Events.MEDIA_INFO, info => {
          const videoCodec = info.videoCodec || 'Unknown';
          const audioCodec = info.audioCodec || 'Unknown';
          setMetrics(previous => ({ ...previous, videoCodec, audioCodec,
            aacCheck: modeRef.current === 'aac-check' ? (/aac/i.test(audioCodec) ? 'AAC track detected · decode pending' : 'AAC track not detected · ' + audioCodec) : previous.aacCheck,
            resolution: info.width && info.height ? info.width + ' × ' + info.height : previous.resolution }));
          log('MEDIA INFO · video=' + videoCodec + ' · audio=' + audioCodec);
          if (modeRef.current === 'aac-check') log(/aac/i.test(audioCodec) ? 'AAC CHECK · AAC audio track detected' : 'AAC CHECK · source audio is ' + audioCodec, /aac/i.test(audioCodec) ? 'info' : 'warn');
        });
        player.on(mpegts.Events.STATISTICS_INFO, info => {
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
    const elapsed = ((performance.now() - startedAt.current) / 1000).toFixed(2);
    setMetrics(previous => ({ ...previous, firstFrame: elapsed + ' s' }));
    setStatus('PLAYING · ' + (selectedRef.current?.name || 'Live channel'));
    log('PLAYING · first frame/event in ' + elapsed + ' s');
    if (modeRef.current === 'aac-check') log('AAC CHECK · media element entered PLAYING; browser accepted the current audio/video stream');
    updateVideoMetrics();
  }
  function onWaiting() {
    setStatus('Buffering · waiting for stream data…');
    log('BUFFERING / WAITING', 'warn');
  }
  function onStalled() {
    setStatus('Network stalled · no new media data received');
    log('NETWORK STALLED', 'warn');
    setSession(previous => ({ ...previous, stalls: previous.stalls + 1 }));
  }
  function onError() {
    const video = videoRef.current;
    if (!video || !video.error) return;
    const message = 'HTMLMediaError code=' + video.error.code + ' · ' + (video.error.message || 'No browser detail');
    setStatus(message);
    log(message, 'error');
  }

  function copyReport() {
    const video = videoRef.current;
    const report = [
      'JOKSTREAM PLAYER LAB · DIAGNOSTIC REPORT',
      'Generated: ' + new Date().toISOString(),
      'Catalogue: ' + channels.length + ' channels · ' + categories.length + ' categories',
      'Upstream: Tuliprox 3.3.216 · latest import: 76,778 channels / 213 groups / 0 input errors · output target success (deployment log)',
      'Roadmap: Phase 4 playback verification · Phase 5 weak-network recovery · Phase 6 device/endurance testing',
      'Last catalogue update: ' + lastUpdated,
      'Selected channel: ' + (selected?.name || 'None') + ' · ID ' + (selected?.stream_id || '—'),
      'Playback mode: ' + mode,
      'Stream URL: ' + (sourceRef.current || '—'),
      'Status: ' + status,
      'Session: plays=' + session.plays + ', errors=' + session.errors + ', stalls=' + session.stalls + ', started=' + session.startedAt,
      'Metrics: ' + JSON.stringify(metrics),
      'Browser: ' + navigator.userAgent,
      'MSE: ' + (typeof MediaSource !== 'undefined'),
      'MPEG-TS supported: ' + mpegts.isSupported(),
      'HLS.js supported: ' + Hls.isSupported(),
      'AAC playback capability: ' + (video?.canPlayType('audio/aac') || 'unknown'),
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
        <div className="lab-kicker">INDEPENDENT STREAMING TEST ENVIRONMENT</div>
        <h1>JOKSTREAM <span>PLAYER LAB</span></h1>
        <p>Live playback diagnostics · Tuliprox upstream · transport, codec and recovery tests</p>
      </div>
      <span className="lab-pill">{loading ? 'CONNECTING' : 'TULIPROX TEST LINK'}</span>
    </header>

    <section className="lab-card progress-card">
      <div className="lab-section-title"><div><small>TEST ROADMAP · 6 PHASES</small><h2>Verified progress</h2></div><b>PHASE 4 / 6</b></div>
      <div className="verified-summary">
        <div><strong>PASS · Tuliprox connection</strong><span>Version 3.3.216 started successfully on Render.</span></div>
        <div><strong>PASS · Provider catalogue import</strong><span>76,778 channels · 213 groups · 0 input errors in the latest completed run.</span></div>
        <div><strong>PASS · Tuliprox output target</strong><span>The jokstream_output target reported success.</span></div>
        <div className="pending-summary"><strong>NOT YET VERIFIED · Player playback</strong><span>Real channel playback, first-frame timing and sustained audio/video still need confirmation in this lab.</span></div>
      </div>
      <div className="phase-track">
        <div className="phase-item done"><b>01–03</b><span>Provider and catalogue foundation</span><em>Infrastructure checks passed</em></div>
        <div className="phase-item current"><b>04 · CURRENT</b><span>Live playback verification</span><em>MPEG-TS · HLS · audio</em></div>
        <div className="phase-item"><b>05 · NEXT</b><span>Recovery under weak networks</span><em>Reconnect · buffering · bounded retries</em></div>
        <div className="phase-item"><b>06 · FINAL</b><span>Device and endurance checks</span><em>Mobile browsers · long-session stability</em></div>
      </div>
      <p className="lab-hint">The PASS labels above refer to Tuliprox deployment logs, not to successful playback. The lab records playback as passed only after the video element reaches PLAYING and telemetry confirms media data.</p>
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
        <button disabled={!selected || busy} onClick={() => play(selected, 'mpegts')}>▶ Test MPEG-TS</button>
        <button className="hls-button" disabled={!selected || busy} onClick={() => play(selected, 'hls')}>Test HLS</button>
        <button className="aac-button" disabled={!selected || busy} onClick={() => play(selected, 'aac-check')}>♫ AAC Audio Check</button>
        <button className="stop-button" onClick={() => { stop(); setMode('idle'); modeRef.current = 'idle'; setStatus('Playback stopped'); log('PLAYBACK STOPPED'); }}>Stop</button>
        <button className="report-button" onClick={copyReport}>Copy All Report</button>
      </div>
      <p className="lab-hint">MPEG-TS uses the channel's declared container extension, falling back to .ts. HLS explicitly requests .m3u8. AAC Audio Check inspects the audio track reported by the source; it does not transcode or modify the provider stream.</p>
    </section>

    <section className="lab-grid">
      <div className="lab-card">
        <div className="lab-section-title"><div><small>02 / LIVE CATALOGUE</small><h2>Channels</h2></div><b>{visible.length.toLocaleString()} / {channels.length.toLocaleString()}</b></div>
        <div className="gateway-filters">
          <select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((item, index) => <option key={item.category_id ?? index} value={String(item.category_id)}>{item.category_name}</option>)}
          </select>
          <input className="lab-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search channels, IDs or categories…" />
        </div>
        <div className="lab-list">
          {visible.slice(0, MAX_VISIBLE).map(channel => (
            <button key={channel.stream_id} className={'lab-channel ' + (selected?.stream_id === channel.stream_id ? 'chosen' : '')}
              onClick={() => { setSelected(channel); selectedRef.current = channel; setStatus('Selected · ' + channel.name + ' · choose a test mode'); log('CHANNEL SELECTED · ' + channel.stream_id); }}>
              <span><b>{channel.name}</b><small>{channel.category_name || 'Live'} · ID {channel.stream_id}</small></span>
              <i>{selected?.stream_id === channel.stream_id ? '●' : '▶'}</i>
            </button>
          ))}
        </div>
        {visible.length > MAX_VISIBLE && <p className="lab-hint">Showing the first {MAX_VISIBLE} matches. Use search and category filters to locate other channels.</p>}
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
        <div className="lab-metric"><span>Session plays / errors / stalls</span><b>{session.plays} / {session.errors} / {session.stalls}</b></div>
        <div className="lab-log">
          <div className="log-heading"><b>Event & Error Log</b><span>{logs.length} events</span></div>
          {logs.length ? logs.map((item, index) => <div className={'log-entry ' + item.level} key={index}><time>{item.time}</time><span>{item.message}</span></div>) : <p>No events recorded yet.</p>}
        </div>
      </aside>
    </section>
    <footer className="lab-footer">JOKSTREAM PLAYER LAB · AUTHENTICATED PROVIDER GATEWAY · ISOLATED TEST ENVIRONMENT</footer>
  </main>;
}
