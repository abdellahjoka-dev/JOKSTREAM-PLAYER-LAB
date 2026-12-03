import React, { useEffect, useMemo, useRef, useState } from 'react';
import mpegts from 'mpegts.js';
import Hls from 'hls.js';
import './Lab.css';

const EDGE = 'https://jokstream-player-edge.abdonarjah.workers.dev';

async function api(path) {
  const r = await fetch(EDGE + path, { cache: 'no-store' });
  if (!r.ok) throw new Error('Cloudflare HTTP ' + r.status);
  return r.json();
}
function extOf(c) {
  const raw = String(c.container_extension || c.stream_type || 'ts').replace(/^\\./, '').toLowerCase();
  return /^[a-z0-9]{2,8}$/.test(raw) ? raw : 'ts';
}

export default function App() {
  const video = useRef(null), engine = useRef(null), start = useRef(0);
  const [channels,setChannels]=useState([]),[categories,setCategories]=useState([]);
  const [selected,setSelected]=useState(null),[category,setCategory]=useState('all'),[search,setSearch]=useState('');
  const [status,setStatus]=useState('جارٍ تحميل القنوات من Cloudflare…'),[loading,setLoading]=useState(true);
  const [logs,setLogs]=useState([]),[metrics,setMetrics]=useState({first:'—',buffer:'—',codecs:'—'});
  const log = s => setLogs(p=>[new Date().toLocaleTimeString()+' · '+s,...p].slice(0,35));
  const stop = () => { try { engine.current?.destroy(); } catch {} engine.current=null; if(video.current){video.current.pause();video.current.removeAttribute('src');video.current.load();} };
  useEffect(()=>{ load(); return ()=>{try{engine.current?.destroy()}catch{}}; },[]);
  async function load(){
    setLoading(true);setStatus('نتصل بوسيط Cloudflare ونحمّل القنوات…');
    try{
      const [cats,streams]=await Promise.all([api('/api/live/categories'),api('/api/live/streams')]);
      if(!Array.isArray(streams)) throw new Error(streams?.error || 'لم تصل قائمة القنوات');
      setCategories(Array.isArray(cats)?cats:[]);setChannels(streams);
      setStatus('جاهز · '+streams.length.toLocaleString()+' قناة متاحة');log('Cloudflare catalog loaded: '+streams.length+' live channels');
    }catch(e){setStatus('تعذر تحميل القنوات: '+e.message);log('CATALOG ERROR · '+e.message);}
    finally{setLoading(false);}
  }
  const visible=useMemo(()=>{const q=search.trim().toLowerCase();return channels.filter(c=>(category==='all'||String(c.category_id)===String(category))&&(!q||[c.name,c.stream_id,c.category_name].some(x=>String(x||'').toLowerCase().includes(q))));},[channels,category,search]);
  async function play(c){
    stop();setSelected(c);start.current=performance.now();setMetrics({first:'جاري القياس…',buffer:'—',codecs:'—'});
    const ext=extOf(c),url=EDGE+'/stream/'+encodeURIComponent(String(c.stream_id))+'.'+ext;
    setStatus('جارٍ تشغيل '+c.name+' عبر Cloudflare…');log('PLAY '+c.stream_id+' · '+ext);
    const v=video.current;
    try{
      if(ext==='m3u8'){
        if(Hls.isSupported()){const h=new Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:30});engine.current=h;h.on(Hls.Events.ERROR,(_,d)=>{log('HLS '+d.type+' / '+d.details);if(d.fatal)setStatus('خطأ HLS: '+d.details);});h.loadSource(url);h.attachMedia(v);}
        else if(v.canPlayType('application/vnd.apple.mpegurl'))v.src=url;
        else throw new Error('HLS غير مدعوم على هذا المتصفح');
      }else{
        if(!mpegts.isSupported())throw new Error('MPEG-TS غير مدعوم على هذا المتصفح');
        const p=mpegts.createPlayer({type:'mpegts',isLive:true,url},{enableWorker:true,enableStashBuffer:true,stashInitialSize:384*1024,lazyLoad:false,liveBufferLatencyChasing:true,liveBufferLatencyMaxLatency:15,liveBufferLatencyMinRemain:4,autoCleanupSourceBuffer:true,autoCleanupMaxBackwardDuration:45,autoCleanupMinBackwardDuration:15});
        engine.current=p;p.on(mpegts.Events.ERROR,(t,d,i)=>{setStatus('خطأ بث: '+[t,d,i?.code].filter(Boolean).join(' / '));log('MPEGTS ERROR '+t+' / '+d);});
        p.on(mpegts.Events.MEDIA_INFO,i=>setMetrics(m=>({...m,codecs:(i.videoCodec||'?')+' / '+(i.audioCodec||'?')})));
        p.attachMediaElement(v);p.load();
      }
      v.playsInline=true;await v.play().catch(()=>setStatus('المصدر متصل. اضغط تشغيل داخل الفيديو.'));
    }catch(e){setStatus('تعذر التشغيل: '+e.message);log('PLAYER ERROR '+e.message);}
  }
  const onPlaying=()=>{const t=((performance.now()-start.current)/1000).toFixed(2);setMetrics(m=>({...m,first:t+' s'}));setStatus('البث يعمل · '+selected?.name);log('PLAYING · '+t+' s');};
  const onTime=()=>{const v=video.current;if(!v)return;const b=v.buffered.length?Math.max(0,v.buffered.end(v.buffered.length-1)-v.currentTime):0;setMetrics(m=>({...m,buffer:b.toFixed(1)+' s'}));};
  return <main className="lab-root">
    <header className="lab-top"><div><div className="lab-kicker">JOKSTREAM / LIVE TV</div><h1>JOK<span>STREAM</span></h1><p>قنواتك جاهزة للمشاهدة · اتصال مباشر عبر Cloudflare</p></div><span className="lab-pill">{loading?'CONNECTING':'LIVE PLAYER'}</span></header>
    <section className="lab-card"><div className="lab-section-title"><div><small>NOW PLAYING</small><h2>{selected?.name||'اختر قناة للمشاهدة'}</h2></div><b>{selected?extOf(selected).toUpperCase():'LIVE'}</b></div>
      <video ref={video} className="lab-video" controls playsInline preload="none" onPlaying={onPlaying} onWaiting={()=>setStatus('جارٍ تحميل البث…')} onStalled={()=>setStatus('توقف وصول البيانات مؤقتًا…')} onTimeUpdate={onTime}/>
      <div className="lab-status">{status}</div>
      <div className="lab-actions"><button disabled={!selected} onClick={()=>selected&&play(selected)}>▶ إعادة التشغيل</button><button className="stop-button" onClick={()=>{stop();setStatus('تم إيقاف التشغيل');}}>إيقاف</button><button className="stop-button" onClick={load}>تحديث القنوات</button></div>
    </section>
    <section className="lab-grid"><div className="lab-card"><div className="lab-section-title"><div><small>CHANNEL GUIDE</small><h2>القنوات</h2></div><b>{visible.length.toLocaleString()}</b></div>
      <div className="gateway-filters"><select value={category} onChange={e=>setCategory(e.target.value)}><option value="all">كل التصنيفات</option>{categories.map(c=><option key={c.category_id} value={String(c.category_id)}>{c.category_name}</option>)}</select><input className="lab-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث عن قناة…"/></div>
      <div className="lab-list">{visible.slice(0,700).map(c=><button key={c.stream_id} className={'lab-channel '+(selected?.stream_id===c.stream_id?'chosen':'')} onClick={()=>play(c)}><span><b>{c.name}</b><small>{c.category_name||'Live'}</small></span><i>{selected?.stream_id===c.stream_id?'●':'▶'}</i></button>)}</div>
      {visible.length>700&&<p className="lab-hint">تظهر أول 700 نتيجة. استخدم البحث للوصول إلى بقية القنوات.</p>}
    </div><aside className="lab-card"><div className="lab-section-title"><div><small>PLAYER DIAGNOSTICS</small><h2>حالة البث</h2></div></div>
      <div className="lab-metric"><span>أول صورة</span><b>{metrics.first}</b></div><div className="lab-metric"><span>الصوت / الفيديو</span><b>{metrics.codecs}</b></div><div className="lab-metric"><span>Buffer</span><b>{metrics.buffer}</b></div><div className="lab-metric"><span>MPEG-TS</span><b>{mpegts.isSupported()?'مدعوم':'غير مدعوم'}</b></div><div className="lab-metric"><span>HLS</span><b>{Hls.isSupported()?'مدعوم':'native / unavailable'}</b></div>
      <div className="lab-log"><b>سجل الاختبار</b>{logs.length?logs.map((x,i)=><div key={i}>{x}</div>):<p>لا توجد أحداث بعد.</p>}</div>
    </aside></section><footer className="lab-footer">JOKSTREAM PLAYER · EDGE-PROXIED STREAM · NO PROVIDER CREDENTIALS IN BROWSER</footer>
  </main>;
}