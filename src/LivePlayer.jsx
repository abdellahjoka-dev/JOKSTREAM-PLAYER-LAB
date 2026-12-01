import React, { useEffect, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import './LivePlayer.css';

const AUDIO_RELAY = 'https://jokstream-audio-relay.onrender.com';

/**
 * Live-TV player.
 * Uses the AAC compatibility relay so Android Chrome receives H.264 + AAC.
 * Keeps a continuous MPEG-TS connection and a jitter-tolerant playback buffer.
 */
export default function LivePlayer({ channel, onStatus }) {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Preparing live stream…');

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel?.id) return undefined;
    let disposed = false;
    const url = AUDIO_RELAY + '/audio/live/' + encodeURIComponent(channel.id) + '.ts';

    const report = message => {
      if (disposed) return;
      setStatus(message);
      onStatus?.(message);
    };

    const cleanup = () => {
      const engine = engineRef.current;
      engineRef.current = null;
      if (!engine) return;
      try { engine.pause(); } catch {}
      try { engine.unload(); } catch {}
      try { engine.detachMediaElement(); } catch {}
      try { engine.destroy(); } catch {}
    };

    const onPlaying = () => report('Playing live');
    const onWaiting = () => report('Buffering live stream…');
    const onStalled = () => report('Stream stalled while waiting for data.');
    const onVideoError = () => {
      const e = video.error;
      report('Browser video error' + (e ? ' (code ' + e.code + ')' : '') + '.');
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onStalled);
    video.addEventListener('error', onVideoError);

    cleanup();
    video.removeAttribute('src');
    video.muted = false;
    video.playsInline = true;
    video.autoplay = false;
    video.load();

    const start = () => {
      if (!mpegts.isSupported()) {
        report('This browser does not support Media Source Extensions required for MPEG-TS.');
        return;
      }

      report('Connecting to live stream…');
      const engine = mpegts.createPlayer(
        { type: 'mpegts', isLive: true, url },
        {
          enableWorker: true,
          enableStashBuffer: true,
          // mpegts.js default is 384 KB; use a modestly larger cushion for mobile jitter.
          stashInitialSize: 512 * 1024,
          // Keep the live HTTP connection open instead of lazy-aborting it after prebuffering.
          lazyLoad: false,
          liveBufferLatencyChasing: true,
          // Favor stable playback over ultra-low latency on variable mobile networks.
          liveBufferLatencyMaxLatency: 25,
          liveBufferLatencyMinRemain: 5,
          // Prevent old back-buffer data from accumulating during long viewing sessions.
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: 60,
          autoCleanupMinBackwardDuration: 30
        }
      );
      engineRef.current = engine;

      engine.on(mpegts.Events.ERROR, (type, detail, info) => {
        if (disposed || engineRef.current !== engine) return;
        const parts = [type, detail, info?.code, info?.msg].filter(Boolean).map(String);
        report('MPEG-TS error: ' + (parts.join(' / ') || 'unknown error') + '.');
      });
      engine.on(mpegts.Events.LOADING_COMPLETE, () => {
        if (!disposed) report('The stream ended or the server closed the connection.');
      });
      engine.on(mpegts.Events.MEDIA_INFO, info => {
        if (!disposed) {
          const tracks = [info?.videoCodec, info?.audioCodec].filter(Boolean).join(' + ');
          report(tracks
            ? 'Stream data received (' + tracks + '); waiting for playback…'
            : 'Stream data received; waiting for playback…');
        }
      });

      try {
        engine.attachMediaElement(video);
        engine.load();
        engine.play().catch(err => {
          if (!disposed) {
            report('Tap Play to start live video and sound: ' +
              (err?.message || 'tap Play on the video controls.'));
          }
        });
      } catch (err) {
        report('Could not initialize MPEG-TS: ' + (err?.message || 'unknown error') + '.');
      }
    };

    start();

    return () => {
      disposed = true;
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onStalled);
      video.removeEventListener('error', onVideoError);
      cleanup();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.id, attempt, channel?.name, onStatus]);

  return (
    <div className="jok-live-player">
      <video ref={videoRef} controls playsInline preload="none" />
      <div className="jok-live-player-actions">
        <span role="status">{status}</span>
        <button type="button" onClick={() => setAttempt(value => value + 1)}>
          <span aria-hidden="true">↻</span> Retry channel
        </button>
      </div>
    </div>
  );
}
