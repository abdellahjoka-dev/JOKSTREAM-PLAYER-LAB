import React, { useEffect, useMemo, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import './Lab.css';

const AAC_ENDPOINT = 'https://jokstream-aac-lab.onrender.com/aac';

function parseM3U(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const out = [];
  let meta = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) { meta = line; continue; }
    if (line.startsWith('#')) continue;
    if (/^https?:\/\//i.test(line) && meta) {
      const attr = name => (meta.match(new RegExp(name + '="([^"]*)"', 'i')) || [])[1] || '';
      const comma = meta.indexOf(',');
      const title = comma >= 0 ? meta.slice(comma + 1).trim() : '';
      out.push({
        id: attr('tvg-id') || String(out.length + 1),
        name: attr('tvg-name') || title || 'Channel ' + (out.length + 1),
        group: attr('group-title') || 'Other',
        logo: attr('tvg-logo'),
        url: line
      });
      meta = '';
    }
  }
  return out;
}

export default function App() {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const startedAt = useRef(0);
  const playGeneration = useRef(0);
  const [channels, setChannels] = useState([]);
  const [selected, setSelected] = useState(-1);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState('idle');
  const [status, setStatus] = useState('حمّل ملف M3U لبدء الاختبار.');
  const [logs, setLogs] = useState([]);
  const [metrics, setMetrics] = useState({ firstFrame: '—', buffer: '—', currentTime: '—', ready: '—' });
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);

  const log = message => setLogs(prev => [new Date().toLocaleTimeString() + ' · ' + message, ...prev].slice(0, 40));
  const stop = () => {
    playGeneration.current += 1;
    try { engineRef.current?.pause(); } catch {}
    try { engineRef.current?.destroy(); } catch {}
    engineRef.current = null;
    const video = videoRef.current;
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
  };

  useEffect(() => () => { try { engineRef.current?.destroy(); } catch {} }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? channels.map((c,i)=>({...c,_i:i})).filter(c => (c.name+' '+c.group+' '+c.id).toLowerCase().includes(q)) : channels.map((c,i)=>({...c,_i:i}));
  }, [channels, search]);

  const loadFile = async file => {
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = parseM3U(text);
      if (!parsed.length) throw new Error('لم أعثر على روابط قنوات داخل الملف. تأكد أنه ملف M3U صالح.');
      stop();
      setChannels(parsed);
      setSelected(-1);
      setFileName(file.name);
      setLogs([]);
      setStatus('تم تحميل ' + parsed.length.toLocaleString() + ' قناة. اختر قناة للاختبار.');
      log('M3U loaded: ' + parsed.length + ' channels · ' + file.name);
    } catch (e) { setStatus(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const play = async (index, pipeline) => {
    const channel = channels[index];
    if (!channel || busy) return;
    stop();
    const generation = playGeneration.current;
    setBusy(true);
    setSelected(index);
    setMode(pipeline);
    setMetrics({ firstFrame: 'جاري القياس…', buffer: '—', currentTime: '—', ready: '—' });
    setStatus(pipeline === 'aac' ? 'تشغيل مسار AAC التجريبي المستقل…' : 'الاتصال المباشر بـ Tuliprox…');
    startedAt.current = performance.now();
    log((pipeline === 'aac' ? 'AAC TEST' : 'ORIGINAL') + ' started · ' + channel.name);
    try {
      const source = pipeline === 'aac'
        ? AAC_ENDPOINT + '?url=' + encodeURIComponent(channel.url)
        : channel.url;
      if (!mpegts.isSupported()) throw new Error('هذا المتصفح لا يدعم Media Source Extensions اللازمة لتشغيل MPEG-TS.');
      const player = mpegts.createPlayer(
        { type: 'mpegts', isLive: true, url: source, cors: true },
        {
          enableWorker: true,
          enableStashBuffer: true,
          stashInitialSize: 384 * 1024,
          lazyLoad: false,
          liveBufferLatencyChasing: true,
          liveBufferLatencyMaxLatency: 12,
          liveBufferLatencyMinRemain: 3,
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: 30,
          autoCleanupMinBackwardDuration: 10
        }
      );
      engineRef.current = player;
      player.on(mpegts.Events.ERROR, (type, detail, info) => {
        const message = [type, detail, info?.code, info?.msg].filter(Boolean).join(' / ');
        setStatus('خطأ في البث: ' + message);
        log('PLAYER ERROR · ' + message);
      });
      player.on(mpegts.Events.MEDIA_INFO, info => {
        log('MEDIA INFO · video=' + (info.videoCodec || 'unknown') + ' · audio=' + (info.audioCodec || 'unknown'));
        setMetrics(m => ({ ...m, ready: (info.videoCodec || '?') + ' / ' + (info.audioCodec || '?') }));
      });
      player.on(mpegts.Events.STATISTICS_INFO, info => {
        setMetrics(m => ({ ...m, buffer: videoRef.current ? Math.max(0, (videoRef.current.buffered.length ? videoRef.current.buffered.end(videoRef.current.buffered.length-1)-videoRef.current.currentTime : 0)).toFixed(1)+' s' : '—' }));
      });
      player.attachMediaElement(videoRef.current);
      player.load();
      await player.play();
      if (generation !== playGeneration.current) return;
      setStatus(pipeline === 'aac' ? 'يعمل عبر محول AAC التجريبي.' : 'يعمل مباشرة من رابط M3U الأصلي.');
    } catch (e) {
      if (generation !== playGeneration.current || e?.name === 'AbortError' || /interrupted by a call to pause/i.test(e?.message || '')) {
        log('IGNORED · obsolete play request cancelled during stream switch/stop');
        return;
      }
      setStatus('تعذر بدء التشغيل: ' + (e.message || e));
      log('START ERROR · ' + (e.message || e));
    } finally { if (generation === playGeneration.current) setBusy(false); }
  };

  const onPlaying = () => {
    if (mode === 'idle') return;
    const elapsed = ((performance.now() - startedAt.current) / 1000).toFixed(2);
    setMetrics(m => ({ ...m, firstFrame: elapsed + ' s' }));
    setStatus('الصورة تعمل · ' + (mode === 'aac' ? 'AAC TEST' : 'ORIGINAL'));
    log('PLAYING · first playback event in ' + elapsed + ' s');
  };
  const onWaiting = () => { setStatus('توقف مؤقت / انتظار بيانات البث…'); log('BUFFERING / WAITING'); };
  const onStalled = () => { setStatus('الشبكة لم تزود المشغل ببيانات جديدة (stalled).'); log('STALLED'); };
  const onTime = () => {
    const v = videoRef.current;
    if (!v) return;
    const ahead = v.buffered.length ? Math.max(0, v.buffered.end(v.buffered.length-1)-v.currentTime) : 0;
    setMetrics(m => ({ ...m, buffer: ahead.toFixed(1)+' s', currentTime: Number.isFinite(v.currentTime) ? v.currentTime.toFixed(1)+' s' : '—' }));
  };

  return <main className="lab-root">
    <header className="lab-top">
      <div><div className="lab-kicker">INDEPENDENT STREAMING EXPERIMENT</div><h1>PLAYER <span>LAB</span></h1><p>مختبر مستقل لاختبار روابط M3U والبث الأصلي وتحويل AAC دون الاعتماد على الموقع الرئيسي.</p></div>
      <span className="lab-pill">ISOLATED TEST</span>
    </header>

    <section className="lab-card">
      <div className="lab-section-title"><div><small>01 / SOURCE</small><h2>ملف قائمة القنوات M3U</h2></div><b>{channels.length.toLocaleString()} قناة</b></div>
      <label className="upload-zone">
        <input type="file" accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain" onChange={e=>loadFile(e.target.files?.[0])} />
        <strong>{busy ? 'جارٍ التحضير…' : 'اختر ملف playlist.m3u من هاتفك'}</strong>
        <span>{fileName || 'تتم قراءة الملف محلياً في المتصفح، ولا يتم رفعه إلى خادم المختبر.'}</span>
      </label>
      <p className="lab-hint">يتم الاحتفاظ بروابط القنوات داخل جلسة المتصفح فقط. لا نعرض بيانات الدخول في سجل التشخيص.</p>
    </section>

    <section className="lab-card">
      <div className="lab-section-title"><div><small>02 / PLAYER</small><h2>اختبار التشغيل المقارن</h2></div><span className="lab-mode">{mode === 'aac' ? 'AAC PIPELINE' : mode === 'original' ? 'DIRECT M3U' : 'READY'}</span></div>
      <video ref={videoRef} className="lab-video" controls playsInline preload="none" onPlaying={onPlaying} onWaiting={onWaiting} onStalled={onStalled} onTimeUpdate={onTime} />
      <div className="lab-status">{status}</div>
      {selected >= 0 && channels[selected] && <div className="selected-channel"><b>{channels[selected].name}</b><span>{channels[selected].group}</span></div>}
      <div className="lab-actions">
        <button disabled={selected<0 || busy} onClick={()=>play(selected,'original')}>▶ تشغيل المصدر الأصلي</button>
        <button className="aac-button" disabled={selected<0 || busy} onClick={()=>play(selected,'aac')}>♫ اختبار AAC الجديد</button>
        <button className="stop-button" onClick={()=>{stop();setMode('idle');setStatus('تم إيقاف الاختبار.');log('STOPPED');}}>إيقاف</button>
      </div>
      <p className="lab-hint">الأصلي يطلب رابط /m3u-stream/ مباشرة. زر AAC يمر عبر خدمة FFmpeg مستقلة داخل المختبر لتحويل الصوت إلى AAC مع إبقاء الفيديو دون إعادة ترميز.</p>
    </section>

    <section className="lab-grid">
      <div className="lab-card">
        <div className="lab-section-title"><div><small>03 / CHANNELS</small><h2>القنوات</h2></div></div>
        <input className="lab-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث عن قناة أو بلد…" />
        <div className="lab-list">{filtered.slice(0,500).map(c=><button key={c._i} className={'lab-channel '+(selected===c._i?'chosen':'')} onClick={()=>{setSelected(c._i);setStatus('تم اختيار '+c.name+' · اختر طريقة التشغيل.')}}><span><b>{c.name}</b><small>{c.group}</small></span><i>{selected===c._i?'●':'○'}</i></button>)}</div>
        {filtered.length>500 && <p className="lab-hint">يعرض أول 500 نتيجة من نتائج البحث لتجنب تحميل واجهة الهاتف.</p>}
      </div>
      <aside className="lab-card">
        <div className="lab-section-title"><div><small>04 / MEASUREMENTS</small><h2>قياسات الجلسة</h2></div></div>
        {Object.entries({ 'أول تشغيل':metrics.firstFrame,'البيانات الوصفية':metrics.ready,'المخزن المؤقت':metrics.buffer,'موضع التشغيل':metrics.currentTime,'دعم MSE':mpegts.isSupported()?'متاح':'غير متاح' }).map(([k,v])=><div className="lab-metric" key={k}><span>{k}</span><b>{v}</b></div>)}
        <div className="lab-log"><b>سجل الأخطاء والأحداث</b>{logs.length?logs.map((x,i)=><div key={i}>{x}</div>):<p>لا توجد أحداث بعد.</p>}</div>
      </aside>
    </section>
    <footer className="lab-footer">PLAYER LAB · NO DEPENDENCY ON THE PRODUCTION WEBSITE</footer>
  </main>;
}
