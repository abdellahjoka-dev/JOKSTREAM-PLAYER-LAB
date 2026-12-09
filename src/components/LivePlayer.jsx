import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Tv, Play, Copy, RefreshCw } from 'lucide-react';
import shaka from 'shaka-player';
import 'movi-player';
import './LivePlayer.css';

const RETRY_DELAYS = [1500, 3000, 6000, 12000, 20000, 30000];

export default function LivePlayer({ channel, onStatus, p2pEnabled = false, onP2PEvent, onPlaybackChange }) {
  const videoRef = useRef(null);
  const moviHostRef = useRef(null);
  const moviPlayerRef = useRef(null);
  const [engine, setEngine] = useState('shaka');
  const playerRef = useRef(null);
  const retryTimerRef = useRef(null);
  const stallTimerRef = useRef(null);
  const retryCountRef = useRef(0);
  const wantsPlaybackRef = useRef(false);
  const [status, setStatus] = useState('Preparing stream…');
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [diagnostic, setDiagnostic] = useState('Waiting for HLS media data');
  const [logs, setLogs] = useState([]);
  const [copyMessage, setCopyMessage] = useState('');
  const [variants, setVariants] = useState([]);
  const [textTracks, setTextTracks] = useState([]);
  const [selectedQuality, setSelectedQuality] = useState('auto');
  const [selectedText, setSelectedText] = useState('off');
  const [buffer, setBuffer] = useState(0);

  const addLog = useCallback((event, detail = '') => {
    const line = '[' + new Date().toISOString() + '] ' + event + (detail ? ' · ' + detail : '');
    setLogs(items => [...items.slice(-99), line]);
  }, []);

  const report = useCallback((message) => {
    setStatus(message);
    onStatus?.(message);
    addLog('PLAYER STATUS', message);
  }, [onStatus, addLog]);

  const scheduleRecovery = useCallback((reason) => {
    if (retryTimerRef.current) return;
    const index = Math.min(retryCountRef.current, RETRY_DELAYS.length - 1);
    const delay = RETRY_DELAYS[index];
    retryCountRef.current += 1;
    report(reason + ' · reconnecting in ' + Math.ceil(delay / 1000) + 's');
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      setAttempt(value => value + 1);
    }, delay);
  }, [report]);

  const startPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!ready) return;
    if (engine === 'movi') {
      const player = moviPlayerRef.current;
      player?.play?.().then?.(() => setStarted(true)).catch?.(() => report('Stream ready · use Movi Player controls'));
      return;
    }
    if (!video) return;
    wantsPlaybackRef.current = true;
    video.play().then(() => setStarted(true)).catch(() => {
      report('Stream is ready · tap Play to begin');
    });
  }, [ready, report, engine]);

  const copyDiagnostics = useCallback(async () => {
    const text = [
      'VISTORA LIVE · PLAYER COMPARISON',
      'Channel: ' + (channel?.name || channel?.title || channel?.id || 'Unknown'),
      'Channel ID: ' + (channel?.id || 'Unknown'),
      'Status: ' + status,
      'Playback: ' + (started ? 'Playing' : ready ? 'Ready' : 'Not started'),
      'Buffer: ' + buffer + 's · Quality: ' + selectedQuality,
      'Engine: ' + (engine === 'shaka' ? 'SERVER 1 · Shaka Player ' + (shaka.version || '5.x') : 'SERVER 2 · Movi Player'),
      'Decoder: ' + diagnostic,
      '',
      ...logs
    ].join(String.fromCharCode(10));
    try {
      await navigator.clipboard.writeText(text);
      setCopyMessage('Report copied. Paste it here in chat.');
      addLog('COPY', 'Diagnostics copied');
    } catch {
      setCopyMessage('Copy was blocked by the browser.');
    }
  }, [channel, status, started, ready, buffer, selectedQuality, diagnostic, logs, addLog, engine]);

  useEffect(() => {
    retryCountRef.current = 0;
    wantsPlaybackRef.current = false;
    setAttempt(0);
    setReady(false);
    setStarted(false);
    setDiagnostic('Waiting for HLS media data');
    setLogs([]);
    setVariants([]);
    setTextTracks([]);
    setSelectedQuality('auto');
    setSelectedText('off');
    setCopyMessage('');
    if (p2pEnabled) onP2PEvent?.('p2p_fallback');
    addLog('ENGINE SELECTED', engine === 'shaka' ? 'SERVER 1 · Shaka Player' : 'SERVER 2 · Movi Player');
    addLog('CHANNEL SELECTED', 'ID ' + channel?.id + ' · ' + (channel?.name || channel?.title || 'Live channel'));
  }, [channel?.id, p2pEnabled, onP2PEvent, addLog, engine]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel?.id || engine !== 'shaka') return undefined;

    let disposed = false;
    let player = null;
    let stallTimer = null;

    const refreshTracks = () => {
      if (!player || disposed) return;
      const allVariants = player.getVariantTracks?.() || [];
      const unique = new Map();
      allVariants.filter(track => track.videoId != null || track.height).forEach(track => {
        const key = String(track.height || track.bandwidth || track.id);
        if (!unique.has(key)) unique.set(key, track);
      });
      setVariants(Array.from(unique.values()).sort((a, b) => (a.height || 0) - (b.height || 0)));
      setTextTracks(player.getTextTracks?.() || []);
    };

    const clearTimers = () => {
      clearTimeout(retryTimerRef.current);
      clearTimeout(stallTimerRef.current);
      clearTimeout(stallTimer);
      retryTimerRef.current = null;
      stallTimerRef.current = null;
    };

    const onPlaying = () => {
      if (disposed) return;
      clearTimeout(stallTimer);
      clearTimeout(stallTimerRef.current);
      setStarted(true);
      setReady(true);
      setDiagnostic('Video frames are playing');
      onPlaybackChange?.(true);
      retryCountRef.current = 0;
      report('Playing · Shaka adaptive streaming active');
    };

    const onWaiting = () => {
      if (disposed || video.paused) return;
      report('Buffering · waiting for live media');
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (!disposed && !video.paused && video.readyState < 3) {
          addLog('RECOVERY', 'Playback stalled for 18 seconds; reconnecting');
          scheduleRecovery('Playback stalled');
        }
      }, 18000);
      stallTimerRef.current = stallTimer;
    };

    const onMediaError = () => {
      const error = video.error;
      const message = 'HTMLMediaError ' + (error?.code || 0) + ': ' + (error?.message || 'Unknown');
      setDiagnostic(message);
      addLog('MEDIA ERROR', message);
      scheduleRecovery('Browser media error');
    };

    const readHlsHealth = () => {
      const healthUrl = 'https://vistora-live-hls.abdonarjah.workers.dev/health?channel=' + encodeURIComponent(channel.id);
      fetch(healthUrl, { cache: 'no-store', signal: AbortSignal.timeout(7000) })
        .then(async response => {
          const data = await response.json().catch(() => ({}));
          const snapshot = {
            httpStatus: response.status,
            running: data.running,
            storedRunning: data.storedRunning,
            pumpActive: data.pumpActive,
            segments: data.segments,
            freshSegments: data.freshSegments,
            sourceAgeMs: data.sourceAgeMs,
            lastSegmentAgeMs: data.lastSegmentAgeMs,
            lastSegmentBytes: data.lastSegmentBytes,
            audioType: data.audioType,
            videoPid: data.videoPid,
            lastError: data.lastError
          };
          addLog('HLS WORKER HEALTH', JSON.stringify(snapshot));
        })
        .catch(error => addLog('HLS WORKER HEALTH', 'Health request failed: ' + (error?.message || 'unknown')));
    };

    const onShakaError = (event) => {
      const error = event.detail || event;
      const message = 'Shaka error code=' + (error.code || 'unknown') +
        ' category=' + (error.category || 'unknown') +
        ' severity=' + (error.severity || 'unknown');
      setDiagnostic(message);
      addLog('SHAKA ERROR', message);
      // Capture Shaka's structured HTTP failure details while stripping URL query strings
      // and response bodies so ticket credentials and provider payloads are never copied.
      if (Array.isArray(error.data) && error.data.length) {
        const safeUri = value => {
          if (typeof value !== 'string') return undefined;
          try { const uri = new URL(value); return uri.origin + uri.pathname; }
          catch { return '[unparseable request URI]'; }
        };
        const safeDetails = error.data.map((value, index) => {
          if (index === 0 && typeof value === 'string') return { requestUri: safeUri(value) };
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const headers = value.headers || {};
            const contentType = typeof headers.get === 'function'
              ? headers.get('content-type')
              : headers['content-type'] || headers['Content-Type'];
            return {
              responseUri: safeUri(value.uri || value.url),
              httpStatus: value.status ?? value.statusCode ?? value.code,
              statusText: value.statusText,
              contentType: contentType || undefined
            };
          }
          if (typeof value === 'number') return { dataValue: value };
          if (typeof value === 'string') return { dataValue: value.slice(0, 120) };
          return { dataType: typeof value };
        });
        const requestTypeNames = ['MANIFEST', 'SEGMENT', 'LICENSE', 'APP', 'TIMING'];
        const requestType = error.data.find(value => typeof value === 'number' && value >= 0 && value <= 4);
        addLog('SHAKA HTTP DETAILS', JSON.stringify({
          code: error.code,
          category: error.category,
          requestType: requestType == null ? 'unknown' : requestTypeNames[requestType],
          details: safeDetails
        }));
      } else {
        addLog('SHAKA HTTP DETAILS', 'No structured HTTP response details were supplied by Shaka');
      }
      if (error.severity === shaka.util.Error.Severity.CRITICAL) {
        readHlsHealth();
        scheduleRecovery('Shaka streaming error');
      }
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', onMediaError);
    const onLoadedMetadata = () => addLog('MEDIA', 'Metadata loaded · ' + video.videoWidth + 'x' + video.videoHeight);
    video.addEventListener('loadedmetadata', onLoadedMetadata);

    const start = async () => {
      try {
        report(attempt ? 'Restoring live connection…' : 'Connecting with Shaka Player…');
        addLog('TICKET REQUEST', 'Requesting existing secure HLS stream ticket');
        const ticketResponse = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=hls-aac&ext=m3u8', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(20000)
        });
        addLog('TICKET RESPONSE', 'HTTP ' + ticketResponse.status);
        const ticket = await ticketResponse.json().catch(() => ({}));
        if (!ticketResponse.ok || !ticket.url) {
          throw new Error(ticket.detail || ticket.error || 'Playback ticket HTTP ' + ticketResponse.status);
        }

        shaka.polyfill.installAll();
        if (!shaka.Player.isBrowserSupported()) {
          throw new Error('This browser does not support Shaka MediaSource playback');
        }

        player = new shaka.Player();
        playerRef.current = player;
        await player.attach(video);
        player.addEventListener('error', onShakaError);
        player.addEventListener('trackschanged', refreshTracks);
        player.addEventListener('adaptation', refreshTracks);
        player.addEventListener('buffering', event => {
          if (!disposed && event.buffering) report('Buffering · Shaka is waiting for media');
        });

        const retryParameters = {
          timeout: 25000,
          stallTimeout: 8000,
          connectionTimeout: 12000,
          maxAttempts: 5,
          baseDelay: 700,
          backoffFactor: 2,
          fuzzFactor: 0.25
        };
        player.configure({
          manifest: { retryParameters: { ...retryParameters, timeout: 20000 } },
          streaming: {
            retryParameters,
            bufferingGoal: 14,
            rebufferingGoal: 2,
            bufferBehind: 24,
            gapDetectionThreshold: 0.5,
            gapJumpTimerTime: 0.25,
            stallEnabled: true,
            stallThreshold: 1,
            stallSkip: 0.1,
            allowMediaSourceRecoveries: true,
            minTimeBetweenRecoveries: 2,
            lowLatencyMode: false
          },
          abr: { enabled: true, defaultBandwidthEstimate: 1500000 }
        });

        video.controls = true;
        video.playsInline = true;
        video.preload = 'auto';
        addLog('SHAKA', 'Player attached · MPEG-TS transmuxing enabled by Shaka');
        await player.load(ticket.url);
        if (disposed) return;
        refreshTracks();
        setReady(true);
        setDiagnostic('HLS manifest loaded · waiting for first decodable media frame');
        report('HLS playlist loaded · Shaka is preparing video');
        addLog('HLS MANIFEST', 'Loaded successfully by Shaka');
        if (wantsPlaybackRef.current) {
          try { await video.play(); } catch { report('Stream ready · press Play to begin'); }
        }
      } catch (error) {
        if (!disposed) {
          const message = error?.message || 'Unknown player setup error';
          setDiagnostic(message);
          addLog('SETUP ERROR', message);
          readHlsHealth();
          if (error?.code || error?.data) {
            const data = Array.isArray(error.data) ? error.data.map((value, index) => {
              if (index === 0 && typeof value === 'string') {
                try { const uri = new URL(value); return { requestUri: uri.origin + uri.pathname }; }
                catch { return { requestUri: '[unparseable request URI]' }; }
              }
              if (value && typeof value === 'object') return {
                httpStatus: value.status ?? value.statusCode ?? value.code,
                statusText: value.statusText,
                responseUri: typeof (value.uri || value.url) === 'string'
                  ? (() => { try { const u = new URL(value.uri || value.url); return u.origin + u.pathname; } catch { return '[unparseable request URI]'; } })()
                  : undefined
              };
              return typeof value === 'number' ? { dataValue: value } : { dataType: typeof value };
            }) : [];
            addLog('SETUP ERROR DETAILS', JSON.stringify({ code: error.code, category: error.category, severity: error.severity, data }));
          }
          scheduleRecovery('Shaka setup failed');
        }
      }
    };

    const metricsTimer = setInterval(() => {
      if (disposed) return;
      let seconds = 0;
      try {
        if (video.buffered.length) seconds = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
      } catch {}
      setBuffer(Math.round(seconds * 10) / 10);
    }, 2500);

    start();

    return () => {
      disposed = true;
      clearTimers();
      clearInterval(metricsTimer);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', onMediaError);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      try { player?.destroy(); } catch {}
      if (playerRef.current === player) playerRef.current = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.id, attempt, report, addLog, onPlaybackChange, scheduleRecovery, engine]);


  // SERVER 2: Movi Player uses its own browser-side adaptive playback pipeline.
  useEffect(() => {
    if (engine !== 'movi' || !channel?.id || !moviHostRef.current) return undefined;
    let disposed = false;
    let element = null;
    const host = moviHostRef.current;
    setReady(false);
    setStarted(false);
    setDiagnostic('Movi Player is preparing the HLS stream');
    const onPlaying = () => {
      if (disposed) return;
      setStarted(true); setReady(true); setDiagnostic('Movi Player is rendering video');
      onPlaybackChange?.(true); report('Playing · SERVER 2 · Movi Player');
    };
    const onWaiting = () => { if (!disposed) report('Buffering · SERVER 2 · Movi Player'); };
    const onError = (event) => {
      if (disposed) return;
      const detail = event?.detail;
      const message = detail?.message || detail?.error?.message || 'Movi Player playback error';
      setDiagnostic(String(message).slice(0, 240));
      addLog('MOVI ERROR', String(message).slice(0, 240));
      report('SERVER 2 failed · try SERVER 1');
    };
    const start = async () => {
      try {
        report('Connecting · SERVER 2 · Movi Player');
        const response = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=hls-aac&ext=m3u8', {
          cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000)
        });
        const ticket = await response.json().catch(() => ({}));
        if (!response.ok || !ticket.url) throw new Error(ticket.detail || ticket.error || 'Playback ticket HTTP ' + response.status);
        if (disposed) return;
        element = document.createElement('movi-player');
        element.setAttribute('src', ticket.url);
        element.setAttribute('controls', '');
        element.setAttribute('playsinline', '');
        element.setAttribute('autoplay', '');
        element.style.width = '100%';
        element.style.height = '100%';
        element.style.display = 'block';
        element.addEventListener('playing', onPlaying);
        element.addEventListener('waiting', onWaiting);
        element.addEventListener('error', onError);
        moviPlayerRef.current = element;
        host.replaceChildren(element);
        setReady(true);
        setDiagnostic('HLS URL supplied to Movi Player · awaiting decodable media');
        report('HLS supplied · SERVER 2 · Movi Player');
      } catch (error) {
        if (!disposed) {
          setDiagnostic(error?.message || 'Movi setup failed');
          addLog('MOVI SETUP ERROR', error?.message || 'Unknown error');
          report('SERVER 2 setup failed · try SERVER 1');
        }
      }
    };
    start();
    return () => {
      disposed = true;
      if (element) {
        element.removeEventListener('playing', onPlaying);
        element.removeEventListener('waiting', onWaiting);
        element.removeEventListener('error', onError);
        try { element.pause?.(); } catch {}
        element.removeAttribute('src');
        element.remove();
      }
      if (moviPlayerRef.current === element) moviPlayerRef.current = null;
      host.replaceChildren();
    };
  }, [engine, channel?.id, attempt, report, addLog, onPlaybackChange]);

  const chooseQuality = (value) => {
    setSelectedQuality(value);
    const player = playerRef.current;
    if (!player) return;
    if (value === 'auto') {
      player.configure({ abr: { enabled: true } });
      return;
    }
    const track = variants.find(item => String(item.height || item.bandwidth || item.id) === value);
    if (track) {
      player.configure({ abr: { enabled: false } });
      player.selectVariantTrack(track, true);
    }
  };

  const chooseText = (value) => {
    setSelectedText(value);
    const player = playerRef.current;
    if (!player) return;
    if (value === 'off') {
      player.setTextTrackVisibility(false);
      return;
    }
    const track = textTracks.find(item => String(item.id) === value);
    if (track) {
      player.selectTextTrack(track);
      player.setTextTrackVisibility(true);
    }
  };

  if (!channel?.id) {
    return <div className="jok-live-player zest-live-player zest-player-idle">
      <video ref={videoRef} playsInline preload="none" />
      <div className="zest-idle-overlay"><Tv size={42} /><strong>VISTORA LIVE</strong><span>Select a channel to start watching</span></div>
    </div>;
  }

  return <div className="jok-live-player zest-live-player">
    <div className="zest-engine-switch" role="group" aria-label="Player engine">
      <button type="button" className={engine === 'shaka' ? 'active' : ''} onClick={() => setEngine('shaka')}>SERVER 1 · SHAKA</button>
      <button type="button" className={engine === 'movi' ? 'active' : ''} onClick={() => setEngine('movi')}>SERVER 2 · MOVI</button>
    </div>
    <div className="zest-video-stage">
      {engine === 'shaka' ? <video ref={videoRef} playsInline preload="auto" /> : <div ref={moviHostRef} className="zest-movi-host" />}
      {!started && <button className="zest-start-overlay" type="button" onClick={startPlayback} disabled={!ready}>
        <span className="zest-start-icon"><Play size={24} fill="currentColor" /></span>
        <strong>{ready ? 'PLAY CHANNEL' : 'WAITING FOR VIDEO'}</strong>
        <small>{ready ? (engine === 'shaka' ? 'SERVER 1 · Shaka ready' : 'SERVER 2 · Movi ready') : 'Preparing the first playable segment'}</small>
      </button>}
    </div>
    {engine === 'shaka' && <div className="zest-shaka-controls">
      <label>Quality
        <select value={selectedQuality} onChange={event => chooseQuality(event.target.value)}>
          <option value="auto">Auto</option>
          {variants.map(track => <option key={track.id} value={String(track.height || track.bandwidth || track.id)}>{track.height ? track.height + 'p' : Math.round((track.bandwidth || 0) / 1000) + ' kbps'}</option>)}
        </select>
      </label>
      <label>Subtitles
        <select value={selectedText} onChange={event => chooseText(event.target.value)}>
          <option value="off">Off</option>
          {textTracks.map(track => <option key={track.id} value={String(track.id)}>{track.language || 'Track'} {track.kind ? '· ' + track.kind : ''}</option>)}
        </select>
      </label>
    </div>}
    <div className="jok-live-player-actions">
      <span role="status">{status}</span>
      <div className="zest-player-action-buttons">
        <button type="button" className="zest-copy-diagnostics-button" onClick={copyDiagnostics}><Copy size={15} /> Copy report</button>
        <button type="button" className="zest-reconnect-button" onClick={() => { retryCountRef.current = 0; setAttempt(value => value + 1); }} aria-label="Reconnect stream"><RefreshCw size={13} /> Reconnect</button>
      </div>
    </div>
    <div className="zest-simple-diagnostics" role="status" aria-live="polite">
      <span>Playback: <strong>{started ? 'Playing' : ready ? 'Ready' : 'Connecting'}</strong></span>
      <span> · Buffer: {buffer}s · {engine === 'shaka' ? 'SERVER 1 · Shaka' : 'SERVER 2 · Movi'}</span>
      <span> · {diagnostic}</span>
      {copyMessage && <span className="zest-copy-message"> · {copyMessage}</span>}
    </div>
  </div>;
}
