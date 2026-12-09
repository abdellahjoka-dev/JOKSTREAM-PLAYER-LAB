import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Tv, Play, Copy } from 'lucide-react';
import './LivePlayer.css';

const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const RETRY_DELAYS = [1500, 3000, 6000, 12000, 20000, 30000];

export default function LivePlayer({ channel, onStatus, p2pEnabled = false, p2pConsent = false, onP2PEvent, onPlaybackChange }) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const wantsPlaybackRef = useRef(false);
  const disposedRef = useRef(false);
  const retryTimerRef = useRef(null);
  const stallTimerRef = useRef(null);
  const stableTimerRef = useRef(null);
  const recoveryCountRef = useRef(0);
  const networkRecoveryRef = useRef(0);
  const mediaRecoveryRef = useRef(0);
  const [status, setStatus] = useState('Preparing stream…');
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [diagnostic, setDiagnostic] = useState('Waiting for HLS media data');
  const [copyMessage, setCopyMessage] = useState('');
  const [diagnosticLog, setDiagnosticLog] = useState([]);
  const addLog = useCallback((event, detail = '') => {
    const line = '[' + new Date().toISOString() + '] ' + event + (detail ? ' · ' + detail : '');
    setDiagnosticLog(items => [...items.slice(-99), line]);
  }, []);
  const [metrics, setMetrics] = useState({ buffer: 0, quality: 'Auto', retries: 0, peers: 0, p2p: false });

  const copyDiagnostics = useCallback(async () => {
    const text = [
      'VISTORA LIVE DIAGNOSTICS',
      'Channel: ' + (channel?.name || channel?.title || channel?.id || 'Unknown'),
      'Channel ID: ' + (channel?.id || 'Unknown'),
      'Status: ' + status,
      'Playback: ' + (started ? 'Active' : ready ? 'Ready' : 'Not started'),
      'Quality: ' + metrics.quality + ' | Buffer: ' + metrics.buffer + 's | Retries: ' + metrics.retries,
      'Decoder: ' + diagnostic,
      '',
      ...diagnosticLog
    ].join(String.fromCharCode(10));
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyMessage('Report copied. Paste it here in chat.');
        addLog('COPY', 'Diagnostics copied');
        return;
      }
    } catch {}
    try {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.left = '-9999px';
      field.style.top = '0';
      document.body.appendChild(field);
      field.focus();
      field.select();
      field.setSelectionRange(0, field.value.length);
      const ok = document.execCommand('copy');
      field.remove();
      setCopyMessage(ok ? 'Report copied. Paste it here in chat.' : 'Copy was blocked. Please try again.');
      addLog('COPY', ok ? 'Diagnostics copied with fallback' : 'Clipboard copy failed');
    } catch {
      setCopyMessage('Copy was blocked. Please try again.');
      addLog('COPY', 'Clipboard copy failed');
    }
  }, [channel, status, started, ready, metrics, diagnostic, diagnosticLog, addLog]);

  const report = useCallback((message) => {
    setStatus(message);
    addLog('PLAYER STATUS', message);
    onStatus?.(message);
  }, [onStatus, addLog]);

  const startPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video || !ready) return;
    wantsPlaybackRef.current = true;
    video.play().then(() => setStarted(true)).catch(() => {
      report('Stream is ready · tap Play to begin');
    });
  }, [ready, report]);

  useEffect(() => {
    recoveryCountRef.current = 0;
    networkRecoveryRef.current = 0;
    mediaRecoveryRef.current = 0;
    wantsPlaybackRef.current = false;
    setAttempt(0);
    setReady(false);
    setStarted(false);
    setDiagnostic('Waiting for HLS media data');
    setCopyMessage('');
    setDiagnosticLog([]);
    addLog('CHANNEL SELECTED', 'ID ' + channel?.id + ' · ' + (channel?.name || channel?.title || 'Live channel'));
    setMetrics({ buffer: 0, quality: 'Auto', retries: 0, peers: 0, p2p: false });
  }, [channel?.id, addLog]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel?.id) return undefined;

    let disposed = false;
    let engine = null;
    let stableSince = 0;
    let nativeSource = false;

    const clearRecoveryTimers = () => {
      clearTimeout(retryTimerRef.current);
      clearTimeout(stallTimerRef.current);
      clearTimeout(stableTimerRef.current);
      retryTimerRef.current = null;
      stallTimerRef.current = null;
      stableTimerRef.current = null;
    };

    const playIfRequested = () => {
      if (!wantsPlaybackRef.current || disposed) return;
      video.play().then(() => setStarted(true)).catch(() => {
        report('Stream connected · press Play to resume');
      });
    };

    const scheduleRecovery = (reason) => {
      if (disposed || retryTimerRef.current) return;
      const index = Math.min(recoveryCountRef.current, RETRY_DELAYS.length - 1);
      const baseDelay = RETRY_DELAYS[index];
      const wait = baseDelay + Math.floor(Math.random() * 800);
      recoveryCountRef.current += 1;
      setMetrics(value => ({ ...value, retries: recoveryCountRef.current }));
      report(reason + ' · reconnecting in ' + Math.ceil(wait / 1000) + 's');
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        if (!disposed) setAttempt(value => value + 1);
      }, wait);
    };

    const recoverStall = (reason) => {
      if (disposed || video.paused || !wantsPlaybackRef.current) return;
      if (engine && networkRecoveryRef.current < 2) {
        networkRecoveryRef.current += 1;
        try {
          engine.startLoad(-1);
          report(reason + ' · refreshing HLS segments');
          clearTimeout(stallTimerRef.current);
          stallTimerRef.current = setTimeout(() => {
            if (!disposed && !video.paused && video.readyState < 3) {
              scheduleRecovery(reason + ' · HLS refresh did not recover playback');
            }
          }, 14000);
          return;
        } catch {}
      }
      scheduleRecovery(reason);
    };

    const onMediaData = (event) => {
      const ranges = [];
      try { for (let i = 0; i < video.buffered.length; i++) ranges.push(video.buffered.start(i).toFixed(2) + '-' + video.buffered.end(i).toFixed(2)); } catch {}
      addLog('MEDIA EVENT', event.type + ' · readyState=' + video.readyState + ' · networkState=' + video.networkState + ' · size=' + video.videoWidth + 'x' + video.videoHeight + ' · buffered=' + (ranges.join(',') || 'none'));
    };

    const onCanPlay = () => {
      addLog('MEDIA EVENT', 'canplay');
      setDiagnostic('Browser reports media is ready to decode');
      setReady(true);
      playIfRequested();
    };

    const onPlaying = () => {
      addLog('MEDIA EVENT', 'playing · playback started');
      clearTimeout(stallTimerRef.current);
      clearTimeout(retryTimerRef.current);
      stallTimerRef.current = null;
      retryTimerRef.current = null;
      stableSince = Date.now();
      video.controls = true;
      setStarted(true);
      setDiagnostic('Video playback started successfully');
      onPlaybackChange?.(true);
      report('Playing · stable connection check running');
      clearTimeout(stableTimerRef.current);
      stableTimerRef.current = setTimeout(() => {
        if (disposed || !stableSince || Date.now() - stableSince < 19000) return;
        recoveryCountRef.current = 0;
        networkRecoveryRef.current = 0;
        mediaRecoveryRef.current = 0;
        setMetrics(value => ({ ...value, retries: 0 }));
        report('Playing · connection stable');
      }, 20000);
    };

    const onWaiting = () => {
      addLog('MEDIA EVENT', 'waiting · waiting for media data');
      if (disposed) return;
      report('Buffering · waiting for live segments');
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = setTimeout(() => recoverStall('Playback buffer stalled'), 18000);
    };

    const onStalled = () => {
      addLog('MEDIA EVENT', 'stalled');
      if (disposed) return;
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = setTimeout(() => recoverStall('Stream stalled'), 18000);
    };

    const onPause = () => {
      if (!disposed && video.readyState > 0 && video.currentTime > 0) onPlaybackChange?.(false);
    };

    const onVideoError = () => {
      addLog('HTML MEDIA ERROR', 'code=' + (video.error?.code || 0) + ' · ' + (video.error?.message || 'No browser message'));
      if (disposed) return;
      const mediaError = video.error;
      const code = mediaError?.code || 0;
      const message = mediaError?.message || 'No browser error message';
      setDiagnostic(('HTMLMediaError code ' + code + ': ' + message).slice(0, 220));
      scheduleRecovery('Video playback error' + (code ? ' · media code ' + code : ''));
    };

    video.addEventListener('loadedmetadata', onMediaData);
    video.addEventListener('loadeddata', onMediaData);
    video.addEventListener('canplaythrough', onMediaData);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onStalled);
    video.addEventListener('error', onVideoError);
    video.addEventListener('pause', onPause);
    video.controls = false;
    video.playsInline = true;
    video.preload = 'auto';

    const start = async () => {
      try {
        report(attempt ? 'Restoring live connection…' : 'Connecting to live stream…');
        addLog('TICKET REQUEST', 'Requesting secure HLS stream ticket');
        const ticketResponse = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=hls-aac&ext=m3u8', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(20000)
        });
        addLog('TICKET RESPONSE', 'HTTP ' + ticketResponse.status + ' · ' + (ticketResponse.ok ? 'OK' : 'FAILED'));
        const ticket = await ticketResponse.json().catch(() => ({}));
        if (!ticketResponse.ok || !ticket.url) {
          throw new Error(ticket.detail || ticket.error || 'Playback ticket HTTP ' + ticketResponse.status);
        }

        const source = ticket.url;
        if (video.canPlayType('application/vnd.apple.mpegurl') && isAppleMobile) {
          nativeSource = true;
          if (p2pEnabled) onP2PEvent?.('p2p_fallback');
          report('Native HLS · P2P unavailable in this browser');
          video.src = source;
          video.load();
          return;
        }

        const HlsModule = await import('hls.js');
        const Hls = HlsModule.default;
        if (Hls.isSupported()) {
          const baseConfig = {
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: -1,
            backBufferLength: 30,
            maxBufferLength: 30,
            maxMaxBufferLength: 45,
            maxBufferSize: 60 * 1000 * 1000,
            manifestLoadingTimeOut: 20000,
            levelLoadingTimeOut: 20000,
            fragLoadingTimeOut: 25000,
            manifestLoadingMaxRetry: 4,
            levelLoadingMaxRetry: 4,
            fragLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 1000,
            levelLoadingRetryDelay: 1000,
            fragLoadingRetryDelay: 1000,
            manifestLoadingMaxRetryTimeout: 12000,
            levelLoadingMaxRetryTimeout: 12000,
            fragLoadingMaxRetryTimeout: 15000
          };
          let HlsPlayer = Hls;
          let p2pActive = false;
          if (p2pEnabled) {
            try {
              const { HlsJsP2PEngine } = await import('p2p-media-loader-hlsjs');
              HlsPlayer = HlsJsP2PEngine.injectMixin(Hls);
              p2pActive = true;
              onP2PEvent?.('p2p_enabled');
              report('Smart P2P enabled · HTTP remains the safety fallback');
            } catch {
              report('P2P module unavailable · continuing with standard HLS');
              onP2PEvent?.('p2p_fallback');
            }
          }
          const createP2PConfig = () => ({
            ...baseConfig,
            p2p: {
              core: {
                swarmId: 'vistora-live-' + String(channel.id),
                announceTrackers: [
                  'wss://tracker.novage.com.ua',
                  'wss://tracker.webtorrent.dev',
                  'wss://tracker.openwebtorrent.com'
                ],
                simultaneousP2PDownloads: 1,
                simultaneousHttpDownloads: 3,
                p2pMaxPeers: 3,
                webRtcOffersCount: 2,
                highDemandTimeWindow: 12,
                p2pNotReceivingBytesTimeoutMs: 3000,
                p2pInactiveLoaderDestroyTimeoutMs: 12000,
                httpNotReceivingBytesTimeoutMs: 5000,
                httpErrorRetries: 3,
                p2pErrorRetries: 1,
                webRtcMaxMessageSize: 64 * 1024
              },
              onHlsJsCreated(p2pHls) {
                const peerEngine = p2pHls.p2pEngine;
                let peers = 0;
                peerEngine?.addEventListener('onPeerConnect', () => {
                  peers += 1;
                  setMetrics(value => ({ ...value, peers, p2p: true }));
                  onP2PEvent?.('p2p_peer_connected');
                  report('P2P peer connected · HTTP fallback remains active');
                });
                peerEngine?.addEventListener('onPeerClose', () => {
                  peers = Math.max(0, peers - 1);
                  setMetrics(value => ({ ...value, peers, p2p: peers > 0 }));
                });
              }
            }
          });
          try {
            engine = p2pActive ? new HlsPlayer(createP2PConfig()) : new HlsPlayer(baseConfig);
          } catch (p2pError) {
            if (!p2pActive) throw p2pError;
            p2pActive = false;
            report('P2P setup failed · switching to standard HLS');
            onP2PEvent?.('p2p_fallback');
            engine = new Hls(baseConfig);
          }
          setMetrics(value => ({ ...value, p2p: p2pActive }));
          hlsRef.current = engine;
          engine.on(Hls.Events.MEDIA_ATTACHED, () => {
            if (!disposed) engine.loadSource(source);
          });
          engine.on(Hls.Events.FRAG_LOADING, (_, data) => {
            if (disposed) return;
            addLog('HLS FRAGMENT REQUEST', 'sn=' + data.frag?.sn + ' · level=' + data.frag?.level + ' · type=' + (data.frag?.type || 'main'));
          });
          engine.on(Hls.Events.FRAG_LOADED, (_, data) => {
            if (disposed) return;
            const stats = data.stats || {};
            const elapsed = stats.loading?.start && stats.loading?.end ? Math.round(stats.loading.end - stats.loading.start) + 'ms' : 'timing unavailable';
            addLog('HLS FRAGMENT RECEIVED', 'sn=' + data.frag?.sn + ' · bytes=' + (stats.loaded || 0) + ' · time=' + elapsed);
          });
          engine.on(Hls.Events.FRAG_BUFFERED, (_, data) => {
            if (disposed) return;
            addLog('HLS FRAGMENT BUFFERED', 'sn=' + data.frag?.sn + ' · media readyState=' + video.readyState + ' · buffered ranges=' + video.buffered.length);
          });
          engine.on(Hls.Events.MANIFEST_PARSED, () => {
            addLog('HLS MANIFEST', 'Parsed successfully');
            if (disposed) return;
            setDiagnostic('HLS manifest parsed; waiting for the first decodable media segment');
            report('HLS playlist loaded · waiting for media data');
            playIfRequested();
          });
          engine.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
            if (!disposed) {
              const level = engine.levels?.[data.level];
              setMetrics(value => ({
                ...value,
                quality: level?.height ? level.height + 'p' : 'Auto'
              }));
            }
          });
          engine.on(Hls.Events.ERROR, (_, data) => {
            addLog('HLS ERROR', [data.type, data.details, data.reason, data.response?.code ? 'HTTP ' + data.response.code : '', 'fatal=' + data.fatal].filter(Boolean).join(' / '));
            if (disposed) return;
            const detail = data.response?.code ? ' · HTTP ' + data.response.code : '';
            const errorText = [data.type, data.details, data.reason, data.response?.code ? 'HTTP ' + data.response.code : ''].filter(Boolean).join(' / ');
            if (errorText) setDiagnostic(('HLS: ' + errorText).slice(0, 220));
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveryRef.current < 2) {
              networkRecoveryRef.current += 1;
              report('HLS network issue' + detail + ' · retrying segment request');
              try { engine.startLoad(-1); } catch { scheduleRecovery('HLS network error'); }
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryRef.current < 2) {
              mediaRecoveryRef.current += 1;
              report('Recovering media decoder…');
              try { engine.recoverMediaError(); } catch { scheduleRecovery('HLS media error'); }
              return;
            }
            scheduleRecovery('HLS connection interrupted' + detail);
          });
          engine.attachMedia(video);
          report('HLS player ready · automatic recovery enabled');
        } else {
          nativeSource = true;
          if (p2pEnabled) onP2PEvent?.('p2p_fallback');
          report('Native HLS fallback · P2P unavailable');
          video.src = source;
          video.load();
        }
      } catch (error) {
        if (!disposed) scheduleRecovery('Connection setup failed · ' + (error?.message || 'network error'));
      }
    };

    const metricsTimer = setInterval(() => {
      if (disposed) return;
      let buffer = 0;
      try {
        if (video.buffered.length) {
          buffer = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
        }
      } catch {}
      setMetrics(value => ({ ...value, buffer: Math.round(buffer * 10) / 10 }));
    }, 3000);

    start();

    return () => {
      disposed = true;
      clearRecoveryTimers();
      clearInterval(metricsTimer);
      video.removeEventListener('loadedmetadata', onMediaData);
      video.removeEventListener('loadeddata', onMediaData);
      video.removeEventListener('canplaythrough', onMediaData);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onStalled);
      video.removeEventListener('error', onVideoError);
      video.removeEventListener('pause', onPause);
      try {
        engine?.stopLoad?.();
        engine?.detachMedia?.();
        engine?.destroy?.();
      } catch {}
      if (hlsRef.current === engine) hlsRef.current = null;
      if (nativeSource) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [channel?.id, attempt, report, p2pEnabled, p2pConsent, onP2PEvent, onPlaybackChange]);

  if (!channel?.id) {
    return <div className="jok-live-player zest-live-player zest-player-idle">
      <video ref={videoRef} playsInline preload="none" />
      <div className="zest-idle-overlay"><Tv size={42} /><strong>VISTORA LIVE</strong><span>Select a channel to start watching</span></div>
    </div>;
  }

  return <div className="jok-live-player zest-live-player">
    <div className="zest-video-stage">
      <video ref={videoRef} controls={started} playsInline preload="auto" />
      {!started && <button className="zest-start-overlay" type="button" onClick={startPlayback} disabled={!ready}>
        <span className="zest-start-icon"><Play size={24} fill="currentColor" /></span>
        <strong>{ready ? 'PLAY CHANNEL' : 'WAITING FOR VIDEO'}</strong>
        <small>{ready ? 'Tap to start · automatic recovery is enabled' : 'Preparing the first playable segment'}</small>
      </button>}
    </div>
    <div className="jok-live-player-actions">
      <span role="status">{status}</span>
      <div className="zest-player-action-buttons">
        <button type="button" className="zest-copy-diagnostics-button" onClick={copyDiagnostics} aria-label="Copy stream diagnostics"><Copy size={15} /> Copy report</button>
        <button type="button" className="zest-reconnect-button" onClick={() => { recoveryCountRef.current = 0; setAttempt(value => value + 1); }} aria-label="Reconnect stream">↻ Reconnect</button>
      </div>
    </div>
    <div className="zest-simple-diagnostics" role="status" aria-live="polite">
      <span>Playback: <strong>{started ? 'Playing' : ready ? 'Ready' : 'Connecting'}</strong></span>
      <span> · {diagnostic}</span>
      {copyMessage && <span className="zest-copy-message"> · {copyMessage}</span>}
    </div>
  </div>;
}
