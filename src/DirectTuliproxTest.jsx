import React,{useEffect,useRef,useState} from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import './DirectTuliproxTest.css';

export default function DirectTuliproxTest(){
 const video=useRef(null), engine=useRef(null);
 const [url,setUrl]=useState(''),[m3u,setM3u]=useState(''),[items,setItems]=useState([]),[chosen,setChosen]=useState('');
 const [status,setStatus]=useState('Paste a Tuliprox stream URL or M3U output URL.'),[mode,setMode]=useState('—'),[vcodec,setVcodec]=useState('—'),[acodec,setAcodec]=useState('—'),[logs,setLogs]=useState([]);
 const log=s=>setLogs(p=>[new Date().toLocaleTimeString()+' · '+s,...p].slice(0,12));
 const stop=()=>{if(engine.current){try{engine.current.destroy()}catch{} engine.current=null;}};
 useEffect(()=>()=>stop(),[]);
 const load=async()=>{
  setStatus('Loading M3U from Tuliprox…');setLogs([]);
  try{
   const r=await fetch(m3u.trim(),{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);
   const t=await r.text(),lines=t.split(/\r?\n/),out=[];let meta='';
   for(const raw of lines){const s=raw.trim();if(!s)continue;if(s.startsWith('#EXTINF')){meta=s;continue;}if(s.startsWith('#'))continue;
    out.push({name:meta.match(/,(.*)$/)?.[1]?.trim()||'Channel '+(out.length+1),group:meta.match(/group-title="([^"]*)"/i)?.[1]||'Other',url:s});meta='';
   }
   if(!out.length)throw Error('No channel URLs found in M3U response.');
   setItems(out);setChosen(out[0].url);setUrl(out[0].url);setStatus('Loaded '+out.length+' channels. Select one below.');log('M3U parsed: '+out.length+' channels.');
  }catch(e){setStatus('Playlist load failed.');log((e.message||String(e))+' · Check URL and Tuliprox CORS permissions.');}
 };
 const play=async(value)=>{
  const src=(value||url).trim();if(!/^https?:\/\//i.test(src)){setStatus('Enter a full HTTPS Tuliprox stream URL.');return;}
  stop();const el=video.current;if(!el)return;setLogs([]);setVcodec('Detecting…');setAcodec('Detecting…');el.pause();el.removeAttribute('src');el.load();
  const hls=/\.m3u8(?:$|[?#])/i.test(src);setMode(hls?'HLS':'MPEG-TS');setStatus('Connecting directly to Tuliprox…');log('Direct stream request started.');
  try{
   if(hls){
    if(Hls.isSupported()){
     const h=new Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:30});engine.current=h;
     h.on(Hls.Events.ERROR,(_,d)=>{const s=[d.type,d.details,d.response?.code,d.reason].filter(Boolean).join(' / ');log('HLS error: '+s+(d.fatal?' · fatal':''));if(d.fatal)setStatus('HLS fatal error: '+s);});
     h.on(Hls.Events.MANIFEST_PARSED,(_,d)=>{setStatus('HLS manifest loaded · '+d.levels.length+' quality levels.');log('HLS manifest parsed.');});
     h.on(Hls.Events.FRAG_PARSING_INIT_SEGMENT,(_,d)=>{const c=d.tracks?.audio?.codec;if(c){setAcodec(c);log('HLS audio codec: '+c);}});
     h.loadSource(src);h.attachMedia(el);
    }else if(el.canPlayType('application/vnd.apple.mpegurl'))el.src=src;
    else throw Error('HLS is not supported by this browser.');
   }else{
    if(!mpegts.isSupported())throw Error('MSE unavailable: MPEG-TS cannot play in this browser.');
    const p=mpegts.createPlayer({type:'mpegts',isLive:true,url:src},{enableWorker:true,enableStashBuffer:true,stashInitialSize:512*1024,lazyLoad:false,liveBufferLatencyChasing:true,liveBufferLatencyMaxLatency:25,liveBufferLatencyMinRemain:5,autoCleanupSourceBuffer:true,autoCleanupMaxBackwardDuration:60,autoCleanupMinBackwardDuration:30});
    engine.current=p;
    p.on(mpegts.Events.ERROR,(a,b,c)=>{const s=[a,b,c?.code,c?.msg].filter(Boolean).join(' / ');setStatus('MPEG-TS error: '+s);log('MPEG-TS error: '+s);});
    p.on(mpegts.Events.MEDIA_INFO,i=>{const v=i.videoCodec||'unknown',a=i.audioCodec||'unknown';setVcodec(v);setAcodec(a);setStatus('Stream metadata received · '+v+' / '+a);log('Media info: video='+v+', audio='+a);if(/aac|mp4a/i.test(a))log('AAC audio detected in source.');else log('AAC not detected; this direct test does not transcode audio.');});
    p.on(mpegts.Events.LOADING_COMPLETE,()=>{setStatus('Stream ended or connection closed.');log('Loading complete.');});
    p.attachMediaElement(el);p.load();
   }
   el.muted=false;el.playsInline=true;
   el.addEventListener('playing',()=>setStatus('Playing directly from Tuliprox.'),{once:true});
   el.addEventListener('waiting',()=>setStatus('Buffering · waiting for Tuliprox data…'),{once:true});
   el.addEventListener('error',()=>{const s='Browser media error code '+(el.error?.code||'unknown');setStatus(s);log(s);},{once:true});
   await el.play().catch(()=>setStatus('Connected. Tap Play on the video to start.'));
  }catch(e){setStatus('Player setup failed: '+(e.message||e));log(e.message||String(e));}
 };
 return <section className="lab-player-card direct-test">
  <div className="section-heading"><div><small>DIRECT ORIGIN / TULIPROX</small><h2>Tuliprox video & AAC test</h2></div><span className="baseline-tag">LAB ONLY</span></div>
  <div className="direct-video"><video ref={video} controls playsInline preload="none"/></div>
  <div className="direct-status">{status}</div>
  <div className="direct-fields"><label>Direct Tuliprox stream URL (.ts / .m3u8)</label><input value={url} onChange={e=>setUrl(e.target.value)} placeholder="Paste full Tuliprox channel URL…"/><button className="refresh" onClick={()=>play()} disabled={!url.trim()}>Test direct stream</button>
   <div className="direct-sep">OR LOAD TULIPROX M3U PLAYLIST</div><input value={m3u} onChange={e=>setM3u(e.target.value)} placeholder="Paste Tuliprox M3U output URL…"/><button className="refresh" onClick={load} disabled={!m3u.trim()}>Load M3U channels</button></div>
  {items.length>0&&<div className="direct-fields"><b>{items.length.toLocaleString()} channels loaded</b><select value={chosen} onChange={e=>{setChosen(e.target.value);setUrl(e.target.value)}}>{items.map((x,i)=><option key={i} value={x.url}>{x.name} · {x.group}</option>)}</select><button className="refresh" onClick={()=>play(chosen)}>Play selected channel</button></div>}
  <div className="direct-diagnostics"><div className="diagnostic-line"><span>Source</span><b>Tuliprox direct</b></div><div className="diagnostic-line"><span>Protocol</span><b>{mode}</b></div><div className="diagnostic-line"><span>Video codec</span><b>{vcodec}</b></div><div className="diagnostic-line"><span>Audio codec / AAC</span><b>{acodec}</b></div><div className="diagnostic-line"><span>MSE</span><b>{mpegts.isSupported()?'Available':'Unavailable'}</b></div><div className="direct-errors"><b>Errors & playback events</b>{logs.length?logs.map((x,i)=><div key={i}>{x}</div>):<p>No errors yet.</p>}</div></div>
  <p className="direct-note">Playback requests go from this browser directly to Tuliprox. AAC is detected when present in the source; this page does not convert other audio codecs. Loading an M3U URL requires browser CORS access.</p>
 </section>;
}