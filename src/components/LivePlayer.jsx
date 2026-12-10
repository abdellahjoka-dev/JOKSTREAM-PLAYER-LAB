import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Play, RefreshCw, Tv } from 'lucide-react';
import './LivePlayer.css';

const PLAYER_LABELS = {
  shaka: 'SERVER 1 · Shaka Player',
  movi: 'SERVER 2 · Movi Player 0.4.1'
};

export default function LivePlayer({
  channel,
  onStatus,
  p2pEnabled = false,
  onP2PEvent,
  onPlaybackChange
}) {
  const videoRef = useRef(null);
  const moviRef = useRef(null);
  const engineRef = useRef(null);
  const [selectedPlayer, setSelectedPlayer] = useState('shaka');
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
    setLogs(items => [...items.slice(-59), line]);
  }, []);

  const report = useCallback((message, event = 'PLAYER STATUS') => {
    setStatus(message);
    onStatus?.(message);
    addLog(event, message);
  }, [onStatus, addLog]);

  useEffect(() => {
    setSelectedPlayer('shaka');
    setSource('');
    setReady(false);
    setStarted(false);
    setDiagnostic('Requesting secure HLS stream ticket');
    setCopyMessage('');
    setLogs([]);
    onPlaybackChange?.(false);
    addLog('CHANNEL SELECTED', 'ID ' + channel?.id + ' · ' + (channel?.name || 'Live channel'));
    if (p2pEnabled) onP2PEvent?.('p2p_fallback');
  }, [channel?.id, addLog]);

  useEffect(() => {
    if (!channel?.id) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const loadTicket = async () => {
      try {
        report('Connecting to live stream…', 'TICKET REQUEST');
        const response = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=hls-aac&ext=m3u8', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
        addLog('TICKET RESPONSE', 'HTTP ' + response.status + ' · ' + (response.ok ? 'OK' : 'FAILED'));
        const ticket = await response.json().catch(() => ({}));
        if (!response.ok || !ticket.url) throw new Error(ticket.detail || ticket.error || 'Playback ticket HTTP ' + response.status);
        if (cancelled) return;
        setSource(ticket.url);
        setDiagnostic('Ticket received · waiting for HLS manifest and media');
        report('Secure stream ticket received · loading player');
      } catch (error) {
        if (cancelled || error?.name === 'AbortError') return;
        setDiagnostic(error?.message || 'Ticket request failed');
        report('Stream ticket unavailable · ' + (error?.message || 'network error'), 'TICKET ERROR');
      }
    };
    loadTicket();
    return () => { cancelled = true; controller.abort(); };
  }, [channel?.id, attempt, report, addLog]);

  useEffect(() => {
    if (!source || !channel?.id) return undefined;
    let disposed = false;
    let player = null;
    let element = null;
    let video = null;

    let healthChecked = false;
    const inspectStreamHealth = async () => {
      if (healthChecked || disposed) return;
      healthChecked = true;
      try {
        const response = await fetch('/api/stream-health/' + encodeURIComponent(channel.id), { cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        const health = result.health || {};
        const summary = {
          upstreamStatus: result.upstreamStatus ?? null,
          running: health.running ?? null,
          freshSegments: health.freshSegments ?? null,
          segments: health.segments ?? null,
          lastSegmentAgeMs: health.lastSegmentAgeMs ?? null,
          lastSegmentBytes: health.lastSegmentBytes ?? null,
          videoPid: health.videoPid ?? null,
          audioType: health.audioType ?? null,
          lastError: health.lastError ?? result.error ?? null
        };
        addLog('HLS SOURCE HEALTH', JSON.stringify(summary));
        if (summary.lastError) setDiagnostic(('HLS source: ' + summary.lastError).slice(0, 240));
      } catch (error) {
        addLog('HLS SOURCE HEALTH ERROR', error?.message || 'Health check failed');
      }
    };

    const setPlaybackStarted = value => {
      if (disposed) return;
      setStarted(value);
      onPlaybackChange?.(value);
    };

    const handleMediaEvent = event => {
      if (disposed) return;
      if (event.type === 'playing') {
        setReady(true);
        setPlaybackStarted(true);
        setDiagnostic('Media is playing');
        report(PLAYER_LABELS[selectedPlayer] + ' · playing', 'MEDIA EVENT');
      } else if (event.type === 'canplay' || event.type === 'loadeddata') {
        setReady(true);
        setDiagnostic('First media data is ready');
      } else if (event.type === 'waiting' || event.type === 'stalled') {
        setDiagnostic('Waiting for live media data');
        report(PLAYER_LABELS[selectedPlayer] + ' · buffering', 'MEDIA EVENT');
      } else if (event.type === 'pause') {
        setPlaybackStarted(false);
      } else if (event.type === 'error') {
        const detail = event.detail?.message || event.detail?.code || event.message || 'Media element error';
        setDiagnostic(String(detail).slice(0, 240));
        report(PLAYER_LABELS[selectedPlayer] + ' · media error', 'MEDIA ERROR');
        inspectStreamHealth();
      }
    };

    const start = async () => {
      setReady(false);
      setStarted(false);
      setDiagnostic('Loading ' + PLAYER_LABELS[selectedPlayer]);
      report(PLAYER_LABELS[selectedPlayer] + ' · initializing');

      if (selectedPlayer === 'shaka') {
        video = videoRef.current;
        if (!video) return;
        video.crossOrigin = 'anonymous';
        video.playsInline = true;
        video.controls = true;
        video.preload = 'auto';
        for (const name of ['loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'pause', 'error']) {
          video.addEventListener(name, handleMediaEvent);
        }
        try {
          const module = await import('shaka-player');
          if (disposed) return;
          const shaka = module.default || module;
          shaka.polyfill?.installAll?.();
          if (shaka.Player?.isBrowserSupported && !shaka.Player.isBrowserSupported()) {
            throw new Error('This browser does not support Shaka Player');
          }
          player = new shaka.Player();
          engineRef.current = player;
          player.addEventListener('error', event => {
            if (disposed) return;
            const data = event.detail || {};
            const message = 'Shaka error ' + (data.code || 'unknown') + ' · ' + (data.message || data.category || 'stream failure');
            setDiagnostic(message.slice(0, 240));
            report(message, 'SHAKA ERROR');\n            inspectStreamHealth();
          });
          player.configure({
            streaming: {
              bufferingGoal: 12,
              rebufferingGoal: 2,
              bufferBehind: 15,
              retryParameters: {
                timeout: 20000,
                maxAttempts: 3,
                baseDelay: 500,
                backoffFactor: 2,
                fuzzFactor: 0.5
              }
            }
          });
          await player.attach(video);
          if (disposed) { await player.destroy(); return; }
          addLog('SHAKA LOAD', source);
          await player.load(source);
          if (disposed) return;
          setReady(true);
          setDiagnostic('Shaka manifest loaded · waiting for first playable frame');
          report('Shaka Player ready · press Play when media is ready');
        } catch (error) {
          if (disposed) return;
          const message = error?.message || 'Shaka initialization failed';
          setDiagnostic(message.slice(0, 240));
          report('Shaka Player error · ' + message, 'SHAKA LOAD ERROR');
        }
        return;
      }

      try {
        await import('movi-player/element');
        if (disposed) return;
        element = moviRef.current;
        if (!element) return;
        await customElements.whenDefined('movi-player');
        if (disposed) return;
        for (const name of ['loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'pause', 'error']) {
          element.addEventListener(name, handleMediaEvent);
        }
        element.setAttribute('controls', '');
        element.setAttribute('playsinline', '');
        element.setAttribute('engine', 'wasm');
        element.setAttribute('title', channel?.name || 'VISTORA LIVE');
        element.style.setProperty('--movi-primary', '#ffd21f');
        element.style.setProperty('--movi-primary-light', '#ffe36a');
        element.style.setProperty('--movi-primary-dark', '#b98a00');
        addLog('MOVI LOAD', 'Movi Player 0.4.1 · independent WASM engine · ' + source);
        element.src = source;
        report('Movi Player 0.4.1 ready · independent playback engine');
      } catch (error) {
        if (disposed) return;
        const message = error?.message || 'Movi Player could not initialize';
        setDiagnostic(message.slice(0, 240));
        report('Movi Player error · ' + message, 'MOVI LOAD ERROR');
      }
    };

    start();

    return () => {
      disposed = true;
      if (video) {
        for (const name of ['loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'pause', 'error']) video.removeEventListener(name, handleMediaEvent);
        try { video.pause(); video.removeAttribute('src'); video.load(); } catch {}
      }
      if (element) {
        for (const name of ['loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'pause', 'error']) element.removeEventListener(name, handleMediaEvent);
        try { const paused = element.pause?.(); paused?.catch?.(() => {}); element.removeAttribute('src'); } catch {}
      }
      if (player) {
        player.destroy().catch(() => {});
        if (engineRef.current === player) engineRef.current = null;
      }
    };
  }, [source, channel?.id, selectedPlayer, attempt, report, addLog, onPlaybackChange]);

  const startPlayback = useCallback(() => {
    if (selectedPlayer === 'shaka' && videoRef.current) {
      videoRef.current.play().catch(error => {
        setDiagnostic(error?.message || 'Playback was blocked by the browser');
        report('Tap Play again to begin playback');
      });
    } else if (selectedPlayer === 'movi' && moviRef.current) {
      const playing = moviRef.current.play?.();
      playing?.catch?.(() => {});
    }
  }, [selectedPlayer, report]);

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
      <button type="button" className={selectedPlayer === 'shaka' ? 'is-active' : ''} onClick={() => switchPlayer('shaka')}>SERVER 1 <span>Shaka Player</span></button>
      <button type="button" className={selectedPlayer === 'movi' ? 'is-active' : ''} onClick={() => switchPlayer('movi')}>SERVER 2 <span>Movi Player 0.4.1</span></button>
    </div>
    <div className="zest-video-stage">
      {selectedPlayer === 'shaka'
        ? <video ref={videoRef} controls playsInline preload="auto" />
        : <movi-player ref={moviRef} controls playsinline style={{ display: 'block', width: '100%', height: '100%', minHeight: '180px', background: '#000' }} />}
      {selectedPlayer === 'shaka' && !started && <button className="zest-start-overlay" type="button" onClick={startPlayback} disabled={!ready}>
        <span className="zest-start-icon"><Play size={24} fill="currentColor" /></span>
        <strong>{ready ? 'PLAY CHANNEL' : 'WAITING FOR VIDEO'}</strong>
        <small>{ready ? 'Tap to start · Shaka Player' : 'Preparing the first playable segment'}</small>
      </button>}
      {selectedPlayer === 'movi' && !started && !ready && <div className="zest-movi-waiting"><span className="progress-spinner" /> Loading Movi Player 0.4.1…</div>}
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
