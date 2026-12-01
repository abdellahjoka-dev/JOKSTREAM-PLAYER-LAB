import React, { useEffect, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import './LivePlayer.css';

const AUDIO_RELAY = 'https://jokstream-audio-relay.onrender.com';

/**
 * Isolated lab player.
 * AAC is preferred when the transport stream exposes multiple audio PIDs.
 * The original relay URL and baseline buffering path remain unchanged.
 */
export default function LivePlayer({ channel, onStatus }) {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Preparing live stream…');
  const [audioTrackInfo, setAudioTrackInfo] = useState('Audio track: waiting for stream metadata');

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel?.id) return undefined;
    let disposed = false;
    let selectedAacPid = null;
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
      setAudioTrackInfo('Audio track: detecting AAC / other codecs…');
      const engine = mpegts.createPlayer(
        { type: 'mpegts', isLive: true, url },
        {
          enableWorker: true,
          enableStashBuffer: true,
          stashInitialSize: 512 * 1024,
          lazyLoad: false,
          liveBufferLatencyChasing: true,
          liveBufferLatencyMaxLatency: 25,
          liveBufferLatencyMinRemain: 5,
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: 60,
          autoCleanupMinBackwardDuration: 30,
          // Keep audio timestamps continuous across live-stream discontinuities.
          fixAudioTimestampGap: true,
          // Be tolerant of timestamp jumps common in provider-side live restarts.
          audioTimestampCorrectionPolicy: 'lenient'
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
        if (disposed) return;
        const videoCodec = info?.videoCodec || 'video unknown';
        const audioCodec = info?.audioCodec || 'audio not detected';
        setAudioTrackInfo('Audio codec: ' + audioCodec);
        report('Stream detected (' + videoCodec + ' + ' + audioCodec + '); waiting for playback…');
      });

      // The lab build exposes MPEG-TS audio PIDs. Prefer AAC when a provider
      // supplies AAC as an alternate to AC-3/E-AC-3 or another primary track.
      if (mpegts.Events.TRACKS_UPDATED) {
        engine.on(mpegts.Events.TRACKS_UPDATED, payload => {
          if (disposed || engineRef.current !== engine) return;
          const tracks = Array.isArray(payload)
            ? payload
            : (payload?.audioTracks || payload?.tracks || []);
          const audioTracks = tracks.filter(track => {
            const kind = String(track?.type || track?.kind || '').toLowerCase();
            return !kind || kind.includes('audio');
          });
          const describe = track => {
            const codec = String(track?.codec || track?.codecName || track?.audioCodec || 'unknown');
            const language = track?.language ? ' · ' + track.language : '';
            return codec + language;
          };
          if (!audioTracks.length) {
            setAudioTrackInfo('Audio track: not reported by stream yet');
            return;
          }
          setAudioTrackInfo('Available audio: ' + audioTracks.map(describe).join(' | '));

          const aacTrack = audioTracks.find(track => {
            const codec = String(track?.codec || track?.codecName || track?.audioCodec || '').toLowerCase();
            return /aac|mp4a|loas/.test(codec);
          });
          const pid = Number(aacTrack?.pid ?? aacTrack?.audioPid);
          if (aacTrack && Number.isFinite(pid) && pid > 0 &&
              audioTracks.length > 1 && selectedAacPid !== pid &&
              typeof engine.switchAudioPid === 'function') {
            try {
              engine.switchAudioPid(pid);
              selectedAacPid = pid;
              setAudioTrackInfo('AAC audio selected (PID ' + pid + ')');
              report('AAC audio track selected automatically.');
            } catch (error) {
              setAudioTrackInfo('AAC track found but could not be selected: ' + (error?.message || 'unknown error'));
            }
          }
        });
      }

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
        <span className="jok-audio-track-status" role="status">{audioTrackInfo}</span>
        <button type="button" onClick={() => setAttempt(value => value + 1)}>
          <span aria-hidden="true">↻</span> Retry channel
        </button>
      </div>
    </div>
  );
}