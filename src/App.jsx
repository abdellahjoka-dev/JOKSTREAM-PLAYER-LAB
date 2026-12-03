import React, { useEffect, useMemo, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import Hls from 'hls.js';
import './Lab.css';

const GATEWAY = 'https://iptv-provider-gateway.abdonarjah.workers.dev';

async function gatewayJson(action, username, password, extra = {}) {
  const url = new URL('/player_api.php', GATEWAY);
  url.searchParams.set('username', username.trim());
  url.searchParams.set('password', password);
  url.searchParams.set('action', action);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, { method: 'GET', cache: 'no-store' });
  const body = await response.text();
  let data;
  try { data = JSON.parse(body); } catch { throw new Error('استجابة غير مفهومة من وسيط Cloudflare (HTTP ' + response.status + ').'); }
  if (!response.ok) throw new Error(data?.error || 'رفض الوسيط الطلب (HTTP ' + response.status + ').');
  if (data?.user_info?.auth === 0) throw new Error('بيانات دخول Gateway غير صحيحة.');
  if (data?.error) throw new Error(data.error);
  return data;
}

function streamExtension(channel) {
  const ext = String(channel.container_extension || channel.stream_type || 'ts').replace(/^\\./, '').toLowerCase();
  return /^[a-z0-9]{2,8}$/.test(ext) ? ext : 'ts';
}

export default function App() {
  const videoRef = useRef(null);
  const engineRef = useRef(null);
  const startedAt = useRef(0);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [channels, setChannels] = useState([]);
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('all');
  const [selected, setSelected] = useState(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('أدخل بيانات دخول Gateway ثم اضغط اتصال.');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState([]);
  const [metrics, setMetrics] = useState({ firstFrame: '—', buffer: '—', currentTime: '—', codecs: '—' });

  const log = message => setLogs(prev => [new Date().toLocaleTimeString() + ' · ' + message, ...prev].slice(0, 40));

  const stop = () => {
    try { engineRef.current?.destroy(); } catch {}
    engineRef.current = null;
    const video = videoRef.current;
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
  };

  useEffect(() => () => { try { engineRef.current?.destroy(); } catch {} }, []);

  const visibleChannels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return channels.filter(c => {
      const inCategory = category === 'all' || String(c.category_id ?? '') === String(category);
      const matches = !q || [c.name, c.stream_id, c.category_name].some(v => String(v || '').toLowerCase().includes(q));
      return inCategory && matches;
    });
  }, [channels, category, search]);

  const connect = async () => {
    if (!username.trim() || !password) { setStatus('أدخل اسم مستخدم Gateway وكلمة مروره.'); return; }
    setBusy(true);
    setStatus('نتحقق من الاتصال بوسيط Cloudflare…');
    setLogs([]);
    stop();
    try {
      const auth = await gatewayJson('', username, password);
      if (auth?.user_info?.auth !== 1) throw new Error('لم يتم قبول بيانات Gateway.');
      log('Cloudflare Worker authenticated · provider status: ' + (auth.user_info.status || 'unknown'));
      setStatus('تم الاتصال. نحمل تصنيفات القنوات…');
      const cats = await gatewayJson('get_live_categories', username, password);
      const streams = await gatewayJson('get_live_streams', username, password);
      if (!Array.isArray(streams)) throw new Error('الوسيط لم يرجع قائمة قنوات صالحة.');
      setCategories(Array.isArray(cats) ? cats : []);
      setChannels(streams);
      setCategory('all');
      setSelected(null);
      setConnected(true);
      setStatus('اتصال ناجح عبر Cloudflare · تم تحميل ' + streams.length.toLocaleString() + ' قناة.');
      log('Live catalog loaded · ' + streams.length + ' channels · ' + (Array.isArray(cats) ? cats.length : 0) + ' categories');
    } catch (error) {
      setConnected(false);
      setStatus('فشل الاتصال: ' + (error.message || error));
      log('GATEWAY ERROR · ' + (error.message || error));
    } finally { setBusy(false); }
  };

  const makeStreamUrl = channel => {
    const ext = streamExtension(channel);
    return GATEWAY + '/live/' + encodeURIComponent(username.trim()) + '/' + encodeURIComponent(password) + '/' + encodeURIComponent(String(channel.stream_id)) + '.' + ext;
  };

  const play = async channel => {
    if (!channel || busy) return;
    stop();
    setSelected(channel);
    setBusy(true);
    setMetrics({ firstFrame: 'جاري القياس…', buffer: '—', currentTime: '—', codecs: '—' });
    startedAt.current = performance.now();
    const url = makeStreamUrl(channel);
    const ext = streamExtension(channel);
    const isHls = ext === 'm3u8';
    setStatus('الاتصال بالقناة عبر Cloudflare…');
    log('PLAY REQUEST · channel id ' + channel.stream_id + ' · .' + ext);
    const video = videoRef.current;
    try {
      if (isHls) {
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
          engineRef.current = hls;
          hls.on(Hls.Events.ERROR, (_, data) => {
            const message = [data.type, data.details, data.response?.code, data.reason].filter(Boolean).join(' / ');
            log('HLS ERROR · ' + message);
            if (data.fatal) setStatus('خطأ HLS: ' + message);
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => { setStatus('تم تحميل HLS manifest عبر Cloudflare.'); log('HLS MANIFEST PARSED'); });
          hls.loadSource(url);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = url;
        } else throw new Error('هذا المتصفح لا يدعم HLS.');
      } else {
        if (!mpegts.isSupported()) throw new Error('المتصفح لا يدعم تشغيل MPEG-TS عبر Media Source Extensions.');
        const player = mpegts.createPlayer({ type: 'mpegts', isLive: true, url, cors: true }, {
          enableWorker: true,
          enableStashBuffer: true,
          stashInitialSize: 384 * 1024,
          lazyLoad: false,
          liveBufferLatencyChasing: true,
          liveBufferLatencyMaxLatency: 15,
          liveBufferLatencyMinRemain: 4,
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: 45,
          autoCleanupMinBackwardDuration: 15
        });
        engineRef.current = player;
        player.on(mpegts.Events.ERROR, (type, detail, info) => {
          const message = [type, detail, info?.code, info?.msg].filter(Boolean).join(' / ');
          setStatus('خطأ MPEG-TS: ' + message);
          log('MPEG-TS ERROR · ' + message);
        });
        player.on(mpegts.Events.MEDIA_INFO, info => {
          setMetrics(m => ({ ...m, codecs: (info.videoCodec || '?') + ' / ' + (info.audioCodec || '?') }));
          log('MEDIA INFO · video=' + (info.videoCodec || '?') + ' · audio=' + (info.audioCodec || '?'));
        });
        player.attachMediaElement(video);
        player.load();
      }
      video.playsInline = true;
      video.muted = false;
      await video.play().catch(() => setStatus('تم الاتصال بالمصدر. اضغط تشغيل داخل نافذة الفيديو لبدء البث.'));
    } catch (error) {
      setStatus('تعذر بدء القناة: ' + (error.message || error));
      log('PLAYER START ERROR · ' + (error.message || error));
    } finally { setBusy(false); }
  };

  const onPlaying = () => {
    const elapsed = ((performance.now() - startedAt.current) / 1000).toFixed(2);
    setMetrics(m => ({ ...m, firstFrame: elapsed + ' s' }));
    setStatus('القناة تعمل عبر وسيط Cloudflare.');
    log('PLAYING · first frame event ' + elapsed + ' s');
  };
  const onTime = () => {
    const v = videoRef.current;
    if (!v) return;
    const ahead = v.buffered.length ? Math.max(0, v.buffered.end(v.buffered.length - 1) - v.currentTime) : 0;
    setMetrics(m => ({ ...m, buffer: ahead.toFixed(1) + ' s', currentTime: Number.isFinite(v.currentTime) ? v.currentTime.toFixed(1) + ' s' : '—' }));
  };

  return <main className="lab-root">
    <header className="lab-top">
      <div><div className="lab-kicker">CLOUDFLARE GATEWAY / LIVE TEST</div><h1>PLAYER <span>LAB</span></h1><p>مختبر بث مستقل يتصل بوسيط Cloudflare مباشرة، دون كشف بيانات المزود الأصلي.</p></div>
      <span className="lab-pill">{connected ? 'GATEWAY CONNECTED' : 'ISOLATED TEST'}</span>
    </header>

    <section className="lab-card">
      <div className="lab-section-title"><div><small>01 / CLOUDFLARE EDGE</small><h2>الاتصال بالوسيط</h2></div><b>{connected ? 'متصل' : 'غير متصل'}</b></div>
      <div className="lab-hint">عنوان الوسيط: {GATEWAY}</div>
      <div className="gateway-fields">
        <label>Gateway username<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} placeholder="اسم مستخدم Gateway" /></label>
        <label>Gateway password<input autoComplete="current-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="كلمة مرور Gateway" /></label>
      </div>
      <div className="lab-actions"><button disabled={busy} onClick={connect}>{busy ? 'جارٍ الاتصال…' : 'اتصال وتحميل القنوات'}</button><button className="stop-button" disabled={!connected || busy} onClick={()=>{stop();setConnected(false);setChannels([]);setCategories([]);setSelected(null);setStatus('تم قطع الاتصال.');}}>قطع الاتصال</button></div>
      <p className="lab-hint">بيانات Gateway تُستخدم في هذه الجلسة فقط ولا تُحفظ في الموقع أو تُرسل إلى أي جهة أخرى. لا تضع بيانات المزود الأصلي هنا.</p>
    </section>

    <section className="lab-card">
      <div className="lab-section-title"><div><small>02 / LIVE PLAYER</small><h2>مشغل القنوات</h2></div><span className="lab-mode">{selected ? (streamExtension(selected) === 'm3u8' ? 'HLS' : 'MPEG-TS') : 'READY'}</span></div>
      <video ref={videoRef} className="lab-video" controls playsInline preload="none" onPlaying={onPlaying} onWaiting={()=>{setStatus('انتظار بيانات البث…');log('BUFFERING / WAITING');}} onStalled={()=>{setStatus('توقف وصول البيانات من المصدر.');log('STALLED');}} onTimeUpdate={onTime} />
      <div className="lab-status">{status}</div>
      {selected && <div className="selected-channel"><b>{selected.name}</b><span>{selected.category_name || selected.category_id || 'Live'}</span></div>}
      <div className="lab-actions"><button disabled={!selected || busy} onClick={()=>play(selected)}>▶ إعادة تشغيل القناة</button><button className="stop-button" onClick={()=>{stop();setStatus('تم إيقاف التشغيل.');log('PLAYER STOPPED');}}>إيقاف</button></div>
      <p className="lab-hint">HLS يُشغّل عبر hls.js أو المشغل الأصلي للجهاز عند توفر رابط m3u8. بقية الامتدادات تُختبر عبر mpegts.js. لا نحول TS إلى HLS تلقائيًا.</p>
    </section>

    <section className="lab-grid">
      <div className="lab-card">
        <div className="lab-section-title"><div><small>03 / LIVE CATALOG</small><h2>القنوات</h2></div><b>{channels.length.toLocaleString()}</b></div>
        <div className="gateway-filters">
          <select value={category} onChange={e=>setCategory(e.target.value)}><option value="all">كل التصنيفات</option>{categories.map(c=><option key={c.category_id} value={String(c.category_id)}>{c.category_name}</option>)}</select>
          <input className="lab-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث عن قناة…" />
        </div>
        <div className="lab-list">{visibleChannels.slice(0,500).map(c=><button key={c.stream_id} className={'lab-channel '+(selected?.stream_id===c.stream_id?'chosen':'')} onClick={()=>play(c)}><span><b>{c.name}</b><small>{c.category_name || c.category_id || 'Live'}</small></span><i>{selected?.stream_id===c.stream_id?'●':'○'}</i></button>)}</div>
        {visibleChannels.length>500 && <p className="lab-hint">تظهر أول 500 نتيجة لتخفيف واجهة الهاتف. استخدم البحث لتضييق النتائج.</p>}
      </div>
      <aside className="lab-card">
        <div className="lab-section-title"><div><small>04 / DIAGNOSTICS</small><h2>قياسات الجلسة</h2></div></div>
        {Object.entries({ 'أول تشغيل':metrics.firstFrame,'الصوت / الفيديو':metrics.codecs,'المخزن المؤقت':metrics.buffer,'موضع التشغيل':metrics.currentTime,'دعم MPEG-TS':mpegts.isSupported()?'متاح':'غير متاح','دعم HLS.js':Hls.isSupported()?'متاح':'غير متاح' }).map(([k,v])=><div className="lab-metric" key={k}><span>{k}</span><b>{v}</b></div>)}
        <div className="lab-log"><b>سجل الأحداث</b>{logs.length?logs.map((x,i)=><div key={i}>{x}</div>):<p>لا توجد أحداث بعد.</p>}</div>
      </aside>
    </section>
    <footer className="lab-footer">PLAYER LAB · CLOUDFLARE EDGE ONLY · PROVIDER CREDENTIALS STAY SERVER-SIDE</footer>
  </main>;
}
