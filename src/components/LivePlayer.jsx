import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Play, RefreshCw, Tv } from 'lucide-react';
import './LivePlayer.css';

const PLAYER_LABELS = {
  hls: 'SMART HLS · Native / hls.js',
  shaka: 'SHAKA · Compatibility fallback'
};

const MEDIA_EVENTS = ['loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'pause', 'error'];

export default function LivePlayer({ channel, onStatus, onPlaybackChange }) {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const requestRef = useRef(null);
  const [selectedPlayer, setSelectedPlayer] = useState('hls');
  const [source, setSource] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Preparing stream…');
  const [diagnostic, setDiagnostic] = useState('Waiting for stream ticket');
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [copyMessage, setCopyMessage] = useState('');
  const [logs, setLogs] = useState([]);

  const addLog = useCallback((event, detail = '') => {
    const line = '[' + new Date().toISOString() + '] ' + event + (detail ? ' · ' + detail : '');
    setLogs(items => [...items.slice(-39), line]);
  }, []);

  const report = useCallback((message, event = 'PLAYER STATUS') => {
    setStatus(message);
    onStatus?.(message);
    addLog(event, message);
  }, [onStatus, addLog]);

  useEffect(() => {
    setSelectedPlayer('hls');
    setSource('');
    setReady(false);
    setStarted(false);
    setDiagnostic('Requesting secure HLS stream ticket');
    setCopyMessage('');
    setLogs([]);
    onPlaybackChange?.(false);
  }, [channel?.id, onPlaybackChange]);

  useEffect(() => {
    if (!channel?.id) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    requestRef.current = controller;
    const loadTicket = async () => {
      try {
        report('Connecting to live stream…', 'TICKET REQUEST');
        const response = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=hls-aac&ext=m3u8', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
        const ticket = await response.json().catch(() => ({}));
        addLog('TICKET RESPONSE', 'HTTP ' + response.status + ' · ' + (response.ok ? 'OK' : 'FAILED'));
        if (!response.ok || !ticket.url) throw new Error(ticket.detail || ticket.error || 'Playback ticket HTTP ' + response.status);
        if (cancelled) return;
        setSource(ticket.url);
        setDiagnostic('Ticket received · preparing adaptive HLS');
        report('Secure stream connected · preparing player');
      } catch (error) {
        if (cancelled || error?.name === 'AbortError') return;
        setDiagnostic(error?.message || 'Ticket request failed');
        report('Stream connection failed · ' + (error?.message || 'network error'), 'TICKET ERROR');
      }
    };
    loadTicket();
    return () => { cancelled = true; controller.abort(); };
  }, [channel?.id, attempt, report, addLog]);

  useEffect(() => {
    if (!source || !channel?.id || !videoRef.current) return undefined;
    let disposed = false;
    const video = videoRef.current;
    let hls = null;
    let shakaPlayer = null;

    const setPlaying = value => {
      if (disposed) return;
      setStarted(value);
      onPlaybackChange?.(value);
    };

    const inspectHealth = async () => {
      try {
        const response = await fetch('/api/stream-health/' + encodeURIComponent(channel.id), { cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        const health = result.health || {};
        const summary = {
          upstreamStatus: result.upstreamStatus ?? null,
          running: health.running ?? null,
          freshSegments: health.freshSegments ?? null,
          segments: health.segments ?? null,
          audioType: health.audioType ?? null,
          videoPid: health.videoPid ?? null,
          lastError: health.lastError ?? result.error ?? null
        };
        addLog('STREAM HEALTH', JSON.stringify(summary));
        if (summary.lastError) setDiagnostic(('Stream source: ' + summary.lastError).slice(0, 220));
      } catch (error) {
        addLog('HEALTH CHECK ERROR', error?.message || 'Health check failed');
      }
    };

    const onMediaEvent = event => {
      if (disposed) return;
      if (event.type === 'playing') {
        setReady(true);
        setPlaying(true);
        setDiagnostic('Live video is playing');
        report(PLAYER_LABELS[selectedPlayer] + ' · playing', 'MEDIA EVENT');
      } else if (event.type === 'loadeddata' || event.type === 'canplay') {
        setReady(true);
        setDiagnostic('First playable media data received');
      } else if (event.type === 'waiting' || event.type === 'stalled') {
        setDiagnostic('Buffering live media · waiting for next segment');
        report(PLAYER_LABELS[selectedPlayer] + ' · buffering', 'MEDIA EVENT');
      } else if (event.type === 'pause') {
        setPlaying(false);
      } else if (event.type === 'error') {
        const message = video.error ? 'Media error code ' + video.error.code : 'Media element error';
        setDiagnostic(message);
        report(message, 'MEDIA ERROR');
        inspectHealth();
      }
    };

    const attachEvents = () => MEDIA_EVENTS.forEach(name => video.addEventListener(name, onMediaEvent));
    const detachEvents = () => MEDIA_EVENTS.forEach(name => video.removeEventListener(name, onMediaEvent));

    const start = async () => {
      setReady(false);
      setStarted(false);
      setDiagnostic('Loading ' + PLAYER_LABELS[selectedPlayer]);
      report(PLAYER_LABELS[selectedPlayer] + ' · initializing');
      video.crossOrigin = 'anonymous';
      video.playsInline = true;
      video.preload = 'auto';
      attachEvents();

      if (selectedPlayer === 'hls') {
        // Safari and iOS use the native HLS stack; Chrome/Android use hls.js.
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = source;
          video.load();
          setDiagnostic('Using native HLS playback');
          return;
        }
        const hlsModule = await import('hls.js');
        const Hls = hlsModule.default || hlsModule;
        if (!Hls.isSupported()) {
          setDiagnostic('HLS engine unavailable · switching to Shaka');
          setSelectedPlayer('shaka');
          return;
        }
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30,
          maxBufferLength: 18,
          maxMaxBufferLength: 30,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 8,
          maxLiveSyncPlaybackRate: 1.1,
          manifestLoadingTimeOut: 20000,
          manifestLoadingMaxRetry: 5,
          levelLoadingTimeOut: 20000,
          levelLoadingMaxRetry: 5,
          fragLoadingTimeOut: 25000,
          fragLoadingMaxRetry: 5,
          startFragPrefetch: true
        });
        engineRef.current = hls;
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (!disposed) hls.loadSource(source);
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (disposed) return;
          setReady(true);
          setDiagnostic('HLS playlist loaded · ready to play');
          report('Smart HLS ready · press Play');
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (disposed || !data?.fatal) return;
          addLog('HLS FATAL ERROR', data.type + ' · ' + data.details);
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            setDiagnostic('Network interrupted · reconnecting HLS');
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            setDiagnostic('Recovering media decoder');
            hls.recoverMediaError();
          } else {
            setDiagnostic('HLS playback failed · checking source');
            report('HLS playback error · ' + data.details, 'HLS ERROR');
            inspectHealth();
            hls.destroy();
          }
        });
        hls.attachMedia(video);
        return;
      }

      try {
        const module = await import('shaka-player');
        if (disposed) return;
        const shaka = module.default || module;
        shaka.polyfill?.installAll?.();
        if (shaka.Player?.isBrowserSupported && !shaka.Player.isBrowserSupported()) {
          throw new Error('Shaka is not supported by this browser');
        }
        shakaPlayer = new shaka.Player();
        engineRef.current = shakaPlayer;
        shakaPlayer.addEventListener('error', event => {
          if (disposed) return;
          const detail = event.detail || {};
          const message = 'Shaka error ' + (detail.code || 'unknown');
          setDiagnostic(message);
          report(message, 'SHAKA ERROR');
          inspectHealth();
        });
        shakaPlayer.configure({
          streaming: {
            bufferingGoal: 18,
            rebufferingGoal: 3,
            bufferBehind: 30,
            retryParameters: { timeout: 25000, maxAttempts: 5, baseDelay: 500, backoffFactor: 2, fuzzFactor: 0.5 }
          }
        });
        await shakaPlayer.attach(video);
        if (disposed) { await shakaPlayer.destroy(); return; }
        await shakaPlayer.load(source);
        if (disposed) return;
        setReady(true);
        setDiagnostic('Shaka playlist loaded · ready to play');
        report('Shaka compatibility player ready · press Play');
      } catch (error) {
        if (disposed) return;
        setDiagnostic(error?.message || 'Shaka initialization failed');
        report('Shaka player error · ' + (error?.message || 'unknown'), 'SHAKA ERROR');
      }
    };

    start().catch(error => {
      if (!disposed) {
        setDiagnostic(error?.message || 'Player initialization failed');
        report('Player initialization failed', 'PLAYER ERROR');
      }
    });

    return () => {
      disposed = true;
      detachEvents();
      try { video.pause(); } catch {}
      try { video.removeAttribute('src'); video.load(); } catch {}
      if (hls) { try { hls.destroy(); } catch {} }
      if (shakaPlayer) { shakaPlayer.destroy().catch(() => {}); }
      if (engineRef.current === hls || engineRef.current === shakaPlayer) engineRef.current = null;
    };
  }, [source, channel?.id, selectedPlayer, attempt, report, addLog, onPlaybackChange]);

  const startPlayback = useCallback(() => {
    videoRef.current?.play().catch(error => {
      setDiagnostic(error?.message || 'Playback was blocked by the browser');
      report('Tap Play again to begin playback');
    });
  }, [report]);

  const switchPlayer = useCallback(next => {
    if (next === selectedPlayer) return;
    setReady(false);
    setStarted(false);
    setDiagnostic('Switching to ' + PLAYER_LABELS[next]);
    setSelectedPlayer(next);
    report('Switching player · ' + PLAYER_LABELS[next]);
    onPlaybackChange?.(false);
  }, [selectedPlayer, report, onPlaybackChange]);

  const copyDiagnostics = useCallback(async () => {
    const text = [
      'VISTORA LIVE DIAGNOSTICS',
      'Channel: ' + (channel?.name || channel?.id || 'Unknown'),
      'Channel ID: ' + (channel?.id || 'Unknown'),
      'Player: ' + PLAYER_LABELS[selectedPlayer],
      'Status: ' + status,
      'Playback: ' + (started ? 'Active' : ready ? 'Ready' : 'Not started'),
      'Decoder: ' + diagnostic,
      '',
      ...logs
    ].join(String.fromCharCode(10));
    try {
      await navigator.clipboard.writeText(text);
      setCopyMessage('Report copied. Paste it here in chat.');
    } catch {
      setCopyMessage('Copy was blocked. Please try again.');
    }
  }, [channel, selectedPlayer, status, started, ready, diagnostic, logs]);

  if (!channel?.id) {
    return <div className="jok-live-player zest-live-player zest-player-idle">
      <video playsInline preload="none" />
      <div className="zest-idle-overlay"><Tv size={42} /><strong>VISTORA LIVE</strong><span>Select a channel to start watching</span></div>
    </div>;
  }

  return <div className="jok-live-player zest-live-player">
    <div className="zest-player-switcher" role="group" aria-label="Select live player">
      <button type="button" className={selectedPlayer === 'hls' ? 'is-active' : ''} onClick={() => switchPlayer('hls')}>AUTO HLS <span>Native / hls.js</span></button>
      <button type="button" className={selectedPlayer === 'shaka' ? 'is-active' : ''} onClick={() => switchPlayer('shaka')}>PLAYER 2 <span>Shaka compatibility</span></button>
    </div>
    <div className="zest-video-stage">
      <video ref={videoRef} controls playsInline preload="auto" />
      {!started && <button className="zest-start-overlay" type="button" onClick={startPlayback} disabled={!ready}>
        <span className="zest-start-icon"><Play size={24} fill="currentColor" /></span>
        <strong>{ready ? 'PLAY CHANNEL' : 'CONNECTING TO LIVE'}</strong>
        <small>{ready ? 'Tap to start · ' + PLAYER_LABELS[selectedPlayer] : 'Preparing the first playable segment'}</small>
      </button>}
    </div>
    <div className="jok-live-player-actions">
      <span role="status">{status}</span>
      <div className="zest-player-action-buttons">
        <button type="button" className="zest-copy-diagnostics-button" onClick={copyDiagnostics}><Copy size={15} /> Copy report</button>
        <button type="button" className="zest-reconnect-button" onClick={() => { setReady(false); setStarted(false); setAttempt(value => value + 1); }}><RefreshCw size={14} /> Reconnect</button>
      </div>
    </div>
    <div className="zest-simple-diagnostics" role="status" aria-live="polite">
      <span>Player: <strong>{PLAYER_LABELS[selectedPlayer]}</strong></span>
      <span> · Playback: <strong>{started ? 'Playing' : ready ? 'Ready' : 'Connecting'}</strong></span>
      <span> · {diagnostic}</span>
      {copyMessage && <span className="zest-copy-message"> · {copyMessage}</span>}
    </div>
  </div>;
}
