import React, { useEffect, useRef, useState } from 'react';
import { Tv, Play } from 'lucide-react';
import './LivePlayer.css';

const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const AD_SMARTLINK = 'https://asiafilm.org/4/a1fe867df81b1ed0dba6d915dd30c1d2';

export default function LivePlayer({ channel, p2pEnabled = false, p2pUpload = false, onStatus }) {
  const videoRef = useRef(null);
  const telemetryClientId = useRef(globalThis.crypto?.randomUUID?.() || ('zest-' + Math.random().toString(36).slice(2) + Date.now()));
  const [mode, setMode] = useState('hls-aac');
  const [status, setStatus] = useState('Preparing stream…');
  const [attempt, setAttempt] = useState(0);
  const [p2pPeers, setP2pPeers] = useState(0);
  const [bytes, setBytes] = useState({ down: 0, up: 0 });
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    setMode('hls-aac');
    setAttempt(0);
    setReady(false);
    setStarted(false);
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
    const onVideoError = () => recover('Playback interrupted');
    const onStalled = () => {
      clearTimeout(stalledTimer);
      stalledTimer = setTimeout(() => recover('Stream stalled'), 18000);
    };
    const onPlaying = () => {
      clearTimeout(stalledTimer);
      recoveryCount = 0;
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
                  p2pMaxPeers: 4,
                  mainStream: { p2pMaxPeers: 4, simultaneousP2PDownloads: 2, simultaneousHttpDownloads: 2, isP2PUploadDisabled: !p2pUpload },
                  secondaryStream: { p2pMaxPeers: 4, simultaneousP2PDownloads: 2, simultaneousHttpDownloads: 2, isP2PUploadDisabled: !p2pUpload }
                }, onHlsJsCreated(instance) {
                  const peerEngine = instance.p2pEngine;
                  peerEngine.addEventListener('onPeerConnect', () => setP2pPeers(value => value + 1));
                  peerEngine.addEventListener('onPeerClose', () => setP2pPeers(value => Math.max(0, value - 1)));
                  peerEngine.addEventListener('onChunkDownloaded', (length, sourceType) => {
                    if (sourceType === 'p2p') setBytes(value => ({ ...value, down: value.down + (Number(length) || 0) }));
                  });
                  peerEngine.addEventListener('onChunkUploaded', length => setBytes(value => ({ ...value, up: value.up + (Number(length) || 0) })));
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
        p2pEnabled,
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
  }, [channel?.id, mode, status, p2pEnabled, p2pPeers, bytes.down, bytes.up]);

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
