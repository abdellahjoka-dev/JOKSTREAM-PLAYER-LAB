import React, { useEffect, useRef, useState } from 'react';
import './LivePlayer.css';
const isAppleMobile=/iPhone|iPad|iPod/i.test(navigator.userAgent);
export default function LivePlayer({channel,p2pEnabled=false,p2pUpload=false,onStatus}){
 const videoRef=useRef(null),telemetryClientId=useRef((globalThis.crypto?.randomUUID?.()||('zest-'+Math.random().toString(36).slice(2)+Date.now()))),[mode,setMode]=useState(()=>isAppleMobile?'hls-aac':'mpegts'),[status,setStatus]=useState('Preparing stream…'),[attempt,setAttempt]=useState(0),[p2pPeers,setP2pPeers]=useState(0),[bytes,setBytes]=useState({down:0,up:0});
 useEffect(()=>{setMode(isAppleMobile?'hls-aac':'mpegts');},[channel?.id]);
 useEffect(()=>{
  const video=videoRef.current;if(!video||!channel?.id)return undefined;let disposed=false,engine=null;
  const report=message=>{if(disposed)return;setStatus(message);onStatus?.(message);};
  const cleanup=()=>{try{engine?.pause?.();engine?.unload?.();engine?.detachMediaElement?.();engine?.destroy?.();}catch{}video.removeAttribute('src');video.load();};
  const events=['playing','waiting','stalled','error'],handlers={playing:()=>report('Playing · '+mode.toUpperCase()),waiting:()=>report('Buffering…'),stalled:()=>report('Waiting for stream data…'),error:()=>report('Browser media error · code '+(video.error?.code||'unknown'))};
  events.forEach(name=>video.addEventListener(name,handlers[name]));cleanup();video.controls=true;video.playsInline=true;video.preload='none';video.muted=false;
  const start=async()=>{try{
   report('Requesting secure playback ticket…');
   const ticketResponse=await fetch('/api/stream-ticket/'+encodeURIComponent(channel.id)+'?mode='+encodeURIComponent(mode)+'&ext=ts',{cache:'no-store'}),ticket=await ticketResponse.json().catch(()=>({}));
   if(!ticketResponse.ok||!ticket.url)throw new Error(ticket.detail||ticket.error||'Ticket HTTP '+ticketResponse.status);
   const source=ticket.url;
   if(mode==='mpegts'){
    const mpegtsModule=await import('mpegts.js');const mpegts=mpegtsModule.default;
    if(!mpegts.isSupported()){report('MPEG-TS unavailable · switching to HLS');setMode('hls-aac');return;}
    engine=mpegts.createPlayer({type:'mpegts',isLive:true,url:source},{enableWorker:true,enableStashBuffer:true,stashInitialSize:512*1024,lazyLoad:false,liveBufferLatencyChasing:true,liveBufferLatencyMaxLatency:25,liveBufferLatencyMinRemain:5,autoCleanupSourceBuffer:true,autoCleanupMaxBackwardDuration:60,autoCleanupMinBackwardDuration:30});
    engine.on(mpegts.Events.ERROR,(type,detail,info)=>{if(!disposed)report('MPEG-TS '+detail+(info?.code?' · '+info.code:''));});
    engine.on(mpegts.Events.MEDIA_INFO,info=>{if(!disposed)report('Stream received · '+[info?.videoCodec,info?.audioCodec].filter(Boolean).join(' + '));});
    engine.attachMediaElement(video);engine.load();engine.play().catch(()=>report('Tap Play to start video and sound.'));
   }else if(video.canPlayType('application/vnd.apple.mpegurl')&&isAppleMobile){
    report('Native HLS · iPhone / Safari compatibility');video.src=source;video.load();video.play().catch(()=>report('Tap Play to start HLS.'));
   }else{
    const HlsModule=await import('hls.js');const Hls=HlsModule.default;
    if(Hls.isSupported()){
    const config={enableWorker:true,lowLatencyMode:false,backBufferLength:30,maxBufferLength:35,maxMaxBufferLength:60};
    if(p2pEnabled){
     const {HlsJsP2PEngine}=await import('p2p-media-loader-hlsjs');
     const HlsWithP2P=HlsJsP2PEngine.injectMixin(Hls);
     engine=new HlsWithP2P({...config,p2p:{core:{swarmId:'zest-hls-live-'+String(channel.id),segmentMemoryStorageLimit:64,announceTrackers:['wss://tracker.novage.com.ua','wss://tracker.webtorrent.dev','wss://tracker.openwebtorrent.com'],p2pMaxPeers:4,mainStream:{p2pMaxPeers:4,simultaneousP2PDownloads:2,simultaneousHttpDownloads:2,isP2PUploadDisabled:!p2pUpload},secondaryStream:{p2pMaxPeers:4,simultaneousP2PDownloads:2,simultaneousHttpDownloads:2,isP2PUploadDisabled:!p2pUpload}},onHlsJsCreated(instance){const pe=instance.p2pEngine;pe.addEventListener('onPeerConnect',()=>setP2pPeers(n=>n+1));pe.addEventListener('onPeerClose',()=>setP2pPeers(n=>Math.max(0,n-1)));pe.addEventListener('onChunkDownloaded',(length,source)=>{if(source==='p2p')setBytes(v=>({...v,down:v.down+(Number(length)||0)}));});pe.addEventListener('onChunkUploaded',length=>setBytes(v=>({...v,up:v.up+(Number(length)||0)})));}}});
    }else engine=new Hls(config);
    engine.on(Hls.Events.ERROR,(_,data)=>{if(!disposed&&data.fatal)report('HLS error · '+data.type+(data.response?.code?' HTTP '+data.response.code:''));});
    engine.loadSource(source);engine.attachMedia(video);engine.on(Hls.Events.MANIFEST_PARSED,()=>video.play().catch(()=>report('Tap Play to start HLS.')));
    report(p2pEnabled?'HLS + optional P2P · HTTP fallback enabled':'HLS compatibility playback');
    }else{report('Using native HLS playback');video.src=source;video.load();video.play().catch(()=>report('Tap Play to start HLS.'));}
   }
  }catch(error){report('Playback setup failed · '+(error?.message||error));}};
  start();return()=>{disposed=true;events.forEach(name=>video.removeEventListener(name,handlers[name]));cleanup();};
 },[channel?.id,mode,attempt,p2pEnabled,p2pUpload,onStatus]);
 useEffect(()=>{
  if(!channel?.id)return undefined;
  const report=()=>{
   const video=videoRef.current;
   let bufferSeconds=0;
   try{if(video?.buffered?.length)bufferSeconds=Math.max(0,video.buffered.end(video.buffered.length-1)-video.currentTime);}catch{}
   const payload={clientId:telemetryClientId.current,channelId:String(channel.id),mode,status,p2pEnabled,p2pPeers,p2pDownBytes:bytes.down,p2pUpBytes:bytes.up,readyState:video?.readyState||0,paused:video?.paused??true,bufferSeconds};
   fetch('/api/telemetry',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),keepalive:true}).catch(()=>{});
  };
  report();const timer=setInterval(report,5000);return()=>clearInterval(timer);
 },[channel?.id,mode,status,p2pEnabled,p2pPeers,bytes.down,bytes.up]);
 if(!channel?.id) return <div className="jok-live-player zest-live-player zest-player-idle"><video ref={videoRef} playsInline preload="none"/><div className="zest-idle-overlay"><Radio size={42}/><strong>ZEST LIVE</strong><span>Select a channel to start watching</span></div></div>;
 return <div className="jok-live-player zest-live-player"><video ref={videoRef} controls playsInline preload="none"/><div className="jok-live-player-actions"><span role="status">{status}</span><div className="zest-player-action-buttons"><button type="button" onClick={()=>setMode(v=>v==='mpegts'?'hls-aac':'mpegts')}>{mode==='mpegts'?'Use HLS':'Use MPEG-TS'}</button><button type="button" onClick={()=>setAttempt(v=>v+1)}>↻ Retry</button></div></div></div>;
}
