import React, { useEffect, useRef, useState } from 'react';
import { Tv, Play } from 'lucide-react';
import './LivePlayer.css';

const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const AD_SMARTLINK = 'https://asiafilm.org/4/a1fe867df81b1ed0dba6d915dd30c1d2';

export default function LivePlayer({ channel, p2pEnabled = true, p2pUpload = true, viewerCount = 0, onStatus }) {
  const videoRef = useRef(null);
  const telemetryClientId = useRef(globalThis.crypto?.randomUUID?.() || ('zest-' + Math.random().toString(36).slice(2) + Date.now()));
  const [mode, setMode] = useState('hls-aac');
  const [status, setStatus] = useState('Preparing stream…');
  const [attempt, setAttempt] = useState(0);
  const [p2pPeers, setP2pPeers] = useState(0);
  const [bytes, setBytes] = useState({ down: 0, up: 0 });
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [p2pActive, setP2pActive] = useState(false);
  const viewerCountRef = useRef(viewerCount);
  const p2pUploadRef = useRef(p2pUpload);
  const p2pEngineRef = useRef(null);
  const p2pTimerRef = useRef(null);
  const playingRef = useRef(false);
  const stableSinceRef = useRef(0);
  const p2pActiveRef = useRef(false);

  useEffect(() => { viewerCountRef.current = viewerCount; }, [viewerCount]);
  useEffect(() => { p2pUploadRef.current = p2pUpload; }, [p2pUpload]);

  useEffect(() => {
    setMode('hls-aac');
    setAttempt(0);
    setReady(false);
    setStarted(false);
    setP2pActive(false);
    p2pActiveRef.current = false;
    playingRef.current = false;
    stableSinceRef.current = 0;
  }, [channel?.id]);

  const startPlayback = () => {
    const video = videoRef.current;
    if (!video || !ready) return;

    // Open the Adsterra Smartlink only from the visitor's explicit Play gesture.
    // Ask the browser to return focus to Zest immediately; background-tab behavior
    // remains browser-dependent and cannot be guaranteed by page JavaScript.
    try {
      window.open(AD_SMARTLINK, '_blank', 'noopener,noreferrer');
      window.focus();
    } catch (error) {
      console.warn('Smartlink could not be opened:', error);
    }

    video.controls = true;
    video.play().then(() => setStarted(true)).catch(() => {
      video.controls = false;
      setStarted(false);
      onStatus?.('Tap Play again when the stream is ready.');
    });
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel?.id) return undefined;
    let disposed = false;
    let engine = null;
    let retryTimer = null;
    let recoveryCount = 0;
    let stalledTimer = null;

    const report = message => {
      if (disposed) return;
      setStatus(message);
      onStatus?.(message);
    };
    const cleanup = () => {
      clearTimeout(retryTimer);
      clearTimeout(stalledTimer);
      try { engine?.pause?.(); engine?.unload?.(); engine?.detachMediaElement?.(); engine?.destroy?.(); } catch {}
      video.removeAttribute('src');
      video.load();
    };
    const recover = reason => {
      if (disposed || retryTimer || recoveryCount >= 4) return;
      const delays = [1200, 2500, 5000, 9000];
      const wait = delays[recoveryCount] || 9000;
      recoveryCount += 1;
      report(reason + ' · restoring connection in ' + Math.ceil(wait / 1000) + 's (' + recoveryCount + '/4)');
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (disposed) return;
        setAttempt(value => value + 1);
      }, wait);
    };
    const disableP2P = () => {
      try {
        p2pEngineRef.current?.applyDynamicConfig?.({
          isP2PDisabled: true,
          isP2PUploadDisabled: true
        });
      } catch {}
      p2pActiveRef.current = false;
      setP2pActive(false);
    };
    const onVideoError = () => {
      playingRef.current = false;
      stableSinceRef.current = 0;
      disableP2P();
      recover('Playback interrupted');
    };
    const onStalled = () => {
      playingRef.current = false;
      stableSinceRef.current = 0;
      disableP2P();
      clearTimeout(stalledTimer);
      stalledTimer = setTimeout(() => recover('Stream stalled'), 18000);
    };
    const onWaiting = () => {
      playingRef.current = false;
      stableSinceRef.current = 0;
      disableP2P();
      report('Buffering…');
    };
    const onPlaying = () => {
      clearTimeout(stalledTimer);
      recoveryCount = 0;
      playingRef.current = true;
      if (!stableSinceRef.current) stableSinceRef.current = Date.now();
      setStarted(true);
      report('Playing · ' + mode.toUpperCase());
    };
    const onCanPlay = () => setReady(true);
    video.addEventListener('error', onVideoError);
    video.addEventListener('stalled', onStalled);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('waiting', () => report('Buffering…'));
    video.controls = false;
    video.playsInline = true;
    video.preload = 'none';
    video.muted = false;

    const start = async () => {
      try {
        report('Requesting secure playback ticket…');
        const ticketResponse = await fetch('/api/stream-ticket/' + encodeURIComponent(channel.id) + '?mode=' + encodeURIComponent(mode) + '&ext=ts', {
          cache: 'no-store',
          signal: AbortSignal.timeout(20000)
        });
        const ticket = await ticketResponse.json().catch(() => ({}));
        if (!ticketResponse.ok || !ticket.url) throw new Error(ticket.detail || ticket.error || 'Ticket HTTP ' + ticketResponse.status);
        const source = ticket.url;

        if (mode === 'mpegts') {
          const mpegtsModule = await import('mpegts.js');
          const mpegts = mpegtsModule.default;
          if (!mpegts.isSupported()) {
            report('MPEG-TS unavailable · switching to HLS');
            setMode('hls-aac');
            return;
          }
          engine = mpegts.createPlayer({ type: 'mpegts', isLive: true, url: source }, {
            enableWorker: true,
            enableStashBuffer: true,
            stashInitialSize: 512 * 1024,
            lazyLoad: false,
            liveBufferLatencyChasing: true,
            liveBufferLatencyMaxLatency: 25,
            liveBufferLatencyMinRemain: 5,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 60,
            autoCleanupMinBackwardDuration: 30
          });
          engine.on(mpegts.Events.ERROR, (type, detail, info) => {
            if (!disposed) recover('MPEG-TS ' + detail + (info?.code ? ' · ' + info.code : ''));
          });
          engine.attachMediaElement(video);
          engine.load();
        } else if (video.canPlayType('application/vnd.apple.mpegurl') && isAppleMobile) {
          report('Native HLS · iPhone / Safari compatibility');
          video.src = source;
          video.load();
        } else {
          const HlsModule = await import('hls.js');
          const Hls = HlsModule.default;
          if (Hls.isSupported()) {
            const config = { enableWorker: true, lowLatencyMode: false, backBufferLength: 30, maxBufferLength: 35, maxMaxBufferLength: 60 };
            if (p2pEnabled) {
              const { HlsJsP2PEngine } = await import('p2p-media-loader-hlsjs');
              const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
              engine = new HlsWithP2P({
                ...config,
                p2p: { core: {
                  swarmId: 'zest-hls-live-' + String(channel.id),
                  segmentMemoryStorageLimit: 64,
                  announceTrackers: ['wss://tracker.novage.com.ua', 'wss://tracker.webtorrent.dev', 'wss://tracker.openwebtorrent.com'],
                  // Start in HTTP-only mode. P2P is enabled later only after the viewer
                  // count and local playback/network health both pass the safety gate.
                  isP2PDisabled: true,
                  isP2PUploadDisabled: true,
                  p2pMaxPeers: 2,
                  mainStream: { isP2PDisabled: true, isP2PUploadDisabled: true, p2pMaxPeers: 2, simultaneousP2PDownloads: 1, simultaneousHttpDownloads: 2, httpDownloadInitialTimeoutMs: 0 },
                  secondaryStream: { isP2PDisabled: true, isP2PUploadDisabled: true, p2pMaxPeers: 2, simultaneousP2PDownloads: 1, simultaneousHttpDownloads: 2, httpDownloadInitialTimeoutMs: 0 }
                }, onHlsJsCreated(instance) {
                  const peerEngine = instance.p2pEngine;
                  p2pEngineRef.current = peerEngine;
                  peerEngine.addEventListener('onPeerConnect', () => setP2pPeers(value => value + 1));
                  peerEngine.addEventListener('onPeerClose', () => setP2pPeers(value => Math.max(0, value - 1)));
                  peerEngine.addEventListener('onChunkDownloaded', (length, sourceType) => {
                    if (sourceType === 'p2p') setBytes(value => ({ ...value, down: value.down + (Number(length) || 0) }));
                  });
                  peerEngine.addEventListener('onChunkUploaded', length => setBytes(value => ({ ...value, up: value.up + (Number(length) || 0) })));

                  if (p2pTimerRef.current) clearInterval(p2pTimerRef.current);
                  p2pTimerRef.current = setInterval(() => {
                    const currentVideo = videoRef.current;
                    if (!currentVideo || !p2pEngineRef.current) return;
                    let bufferSeconds = 0;
                    try {
                      if (currentVideo.buffered.length) {
                        bufferSeconds = Math.max(0, currentVideo.buffered.end(currentVideo.buffered.length - 1) - currentVideo.currentTime);
                      }
                    } catch {}
                    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
                    const effectiveType = String(connection?.effectiveType || '').toLowerCase();
                    const weakNetwork = navigator.onLine === false || Boolean(connection?.saveData) || /^(slow-2g|2g|3g)$/.test(effectiveType);
                    const memory = Number(navigator.deviceMemory || 4);
                    const cores = Number(navigator.hardwareConcurrency || 4);
                    const stablePlayback = playingRef.current && !currentVideo.paused &&
                      currentVideo.readyState >= 3 && bufferSeconds >= 5 &&
                      stableSinceRef.current > 0 && Date.now() - stableSinceRef.current >= 12000 &&
                      !document.hidden;
                    const enoughViewers = viewerCountRef.current >= 2;
                    const canUseP2P = enoughViewers && stablePlayback && !weakNetwork;
                    const peerLimit = Math.min(memory >= 8 ? 24 : memory >= 4 ? 16 : 8,
                      Math.max(2, Math.ceil(Math.sqrt(Math.max(1, viewerCountRef.current - 1)))));
                    const hasStrongUpload = !weakNetwork && bufferSeconds >= 8 &&
                      (connection?.type === 'wifi' ||
                        (effectiveType === '4g' && Number(connection?.downlink || 0) >= 5) ||
                        (!connection && memory >= 4 && cores >= 4));
                    try {
                      peerEngine.applyDynamicConfig({
                        isP2PDisabled: !canUseP2P,
                        isP2PUploadDisabled: !canUseP2P || !p2pUploadRef.current || !hasStrongUpload,
                        p2pMaxPeers: canUseP2P ? peerLimit : 2,
                        simultaneousP2PDownloads: canUseP2P ? Math.min(3, Math.max(1, Math.floor(peerLimit / 6) + 1)) : 1,
                        simultaneousHttpDownloads: 2,
                        httpDownloadInitialTimeoutMs: 0
                      });
                    } catch {}
                    if (p2pActiveRef.current !== canUseP2P) {
                      p2pActiveRef.current = canUseP2P;
                      setP2pActive(canUseP2P);
                    }
                  }, 5000);
                }}
              });
            } else engine = new Hls(config);
            engine.on(Hls.Events.ERROR, (_, data) => {
              if (!disposed && data.fatal) recover('HLS ' + data.type + (data.response?.code ? ' · HTTP ' + data.response.code : ''));
            });
            engine.loadSource(source);
            engine.attachMedia(video);
            engine.on(Hls.Events.MANIFEST_PARSED, () => setReady(true));
            report(p2pEnabled ? 'HLS + optional P2P · HTTP fallback enabled' : 'HLS compatibility playback');
          } else {
            report('Using native HLS playback');
            video.src = source;
            video.load();
          }
        }
      } catch (error) {
        report('Playback setup failed · ' + (error?.message || error));
        recover('Connection setup failed');
      }
    };

    start();
    return () => {
      disposed = true;
      video.removeEventListener('error', onVideoError);
      video.removeEventListener('stalled', onStalled);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('waiting', onWaiting);
      if (p2pTimerRef.current) clearInterval(p2pTimerRef.current);
      p2pTimerRef.current = null;
      p2pEngineRef.current = null;
      p2pActiveRef.current = false;
      setP2pActive(false);
      cleanup();
    };
  }, [channel?.id, mode, attempt, p2pEnabled, p2pUpload, onStatus]);

  useEffect(() => {
    if (!channel?.id) return undefined;
    const reportTelemetry = () => {
      const video = videoRef.current;
      let bufferSeconds = 0;
      try {
        if (video?.buffered?.length) bufferSeconds = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
      } catch {}
      const payload = {
        clientId: telemetryClientId.current,
        channelId: String(channel.id),
        mode,
        status,
        p2pEnabled: p2pActive,
        p2pPeers,
        p2pDownBytes: bytes.down,
        p2pUpBytes: bytes.up,
        readyState: video?.readyState || 0,
        paused: video?.paused ?? true,
        bufferSeconds
      };
      fetch('/api/telemetry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), keepalive: true }).catch(() => {});
    };
    reportTelemetry();
    const timer = setInterval(reportTelemetry, 5000);
    return () => clearInterval(timer);
  }, [channel?.id, mode, status, p2pActive, p2pPeers, bytes.down, bytes.up]);

  if (!channel?.id) {
    return <div className="jok-live-player zest-live-player zest-player-idle">
      <video ref={videoRef} playsInline preload="none"/>
      <div className="zest-idle-overlay"><Tv size={42}/><strong>ZEST LIVE</strong><span>Select a channel to start watching</span></div>
    </div>;
  }
  return <div className="jok-live-player zest-live-player">
    <video ref={videoRef} controls={started} playsInline preload="none"/>
    {!started && <button className="zest-start-overlay" type="button" onClick={startPlayback} disabled={!ready}>
      <span className="zest-start-icon"><Play size={24} fill="currentColor"/></span>
      <strong>{ready ? 'PLAY CHANNEL' : 'PREPARING STREAM…'}</strong>
      <small>{ready ? 'The stream will stay on this page' : 'Please wait for the stream to connect'}</small>
    </button>}
    <div className="jok-live-player-actions">
      <span role="status">{status}</span>
      <div className="zest-player-action-buttons">
        <button type="button" onClick={() => { setAttempt(value => value + 1); }}>↻ Retry now</button>
      </div>
    </div>
  </div>;
}
