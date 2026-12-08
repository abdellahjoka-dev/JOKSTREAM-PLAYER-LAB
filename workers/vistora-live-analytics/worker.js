import { DurableObject } from "cloudflare:workers";
const SITE = "https://vistora-live.pages.dev";
const ALLOWED = /^https:\/\/[a-z0-9-]+\.vistora-live\.pages\.dev$/i;
const TYPES = new Set(["play_start","stall","hls_error","network_error","recovery_attempt","recovery_success","watch_tick","p2p_enabled","p2p_peer_connected","p2p_fallback"]);
export class LiveAnalytics extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.ready=ctx.blockConcurrencyWhile(async()=>{
  ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY,channel_id TEXT NOT NULL,started_at INTEGER NOT NULL,last_seen INTEGER NOT NULL)");
  ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS sessions_channel_seen ON sessions(channel_id,last_seen)");
  ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER NOT NULL,channel_id TEXT NOT NULL,session_id TEXT NOT NULL,type TEXT NOT NULL,value REAL NOT NULL DEFAULT 0)");
  ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS events_ts ON events(ts)");
  await ctx.storage.setAlarm(Date.now()+900000);
 });}
 async fetch(request){await this.ready;const url=new URL(request.url),now=Date.now();
  if(request.method==="GET"&&url.pathname==="/health")return Response.json({ok:true,service:"vistora-live-analytics",storage:"durable-object-sqlite"});
  if(request.method==="GET"&&url.pathname==="/presence"){
   const ch=String(url.searchParams.get("channelId")||"").slice(0,80),cut=now-70000;
   const total=this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE last_seen>?",cut).one().n;
   const count=ch?this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE channel_id=? AND last_seen>?",ch,cut).one().n:0;
   return Response.json({ok:true,viewers:Number(count),totalViewers:Number(total),p2pSuggested:Number(count)>=3});
  }
  if(request.method==="POST"){
   let b;try{b=await request.json()}catch{return Response.json({ok:false,error:"invalid_json"},{status:400});}
   const sid=String(b.sessionId||"").slice(0,80),ch=String(b.channelId||"").slice(0,80);
   if(!/^[a-zA-Z0-9_-]{8,80}$/.test(sid)||!/^[a-zA-Z0-9_-]{1,80}$/.test(ch))return Response.json({ok:false,error:"invalid_ids"},{status:400});
   if(url.pathname==="/presence"){
    if(b.action==="leave")this.ctx.storage.sql.exec("DELETE FROM sessions WHERE session_id=?",sid);
    else if(b.action==="join"||b.action==="heartbeat"){
     const prior=this.ctx.storage.sql.exec("SELECT session_id FROM sessions WHERE session_id=? AND last_seen>?",sid,now-70000).toArray().length>0;
     this.ctx.storage.sql.exec("INSERT INTO sessions(session_id,channel_id,started_at,last_seen) VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET channel_id=excluded.channel_id,last_seen=excluded.last_seen",sid,ch,now,now);
     if(b.action==="join"&&!prior)this.ctx.storage.sql.exec("INSERT INTO events(ts,channel_id,session_id,type,value) VALUES(?,?,?,?,0)",now,ch,sid,"play_start");
    }else return Response.json({ok:false,error:"invalid_action"},{status:400});
    const n=this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE channel_id=? AND last_seen>?",ch,now-55000).one().n;
    const all=this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE last_seen>?",now-55000).one().n;
    this.ctx.storage.sql.exec("INSERT INTO events(ts,channel_id,session_id,type,value) VALUES(?,?,?,?,?)",now,ch,sid,"viewer_snapshot",Number(n));
    this.ctx.storage.sql.exec("INSERT INTO events(ts,channel_id,session_id,type,value) VALUES(?,?,?,?,?)",now,"all",sid,"global_snapshot",Number(all));
    return Response.json({ok:true,viewers:Number(n),totalViewers:Number(all),p2pSuggested:Number(n)>=3});
   }
   if(url.pathname==="/event"){
    if(!TYPES.has(String(b.type||"")))return Response.json({ok:false,error:"invalid_event_type"},{status:400});
    const value=Math.max(0,Math.min(120,Number(b.value)||0));
    this.ctx.storage.sql.exec("INSERT INTO events(ts,channel_id,session_id,type,value) VALUES(?,?,?,?,?)",now,ch,sid,String(b.type),value);
    return Response.json({ok:true});
   }
  }
  if(request.method==="GET"&&url.pathname==="/stats"){
   const since=now-86400000;
   const byType=this.ctx.storage.sql.exec("SELECT type,COUNT(*) AS count,COALESCE(SUM(value),0) AS total FROM events WHERE ts>? AND type NOT IN ('global_snapshot','viewer_snapshot') GROUP BY type",since).toArray();
   const topChannels=this.ctx.storage.sql.exec("SELECT channel_id AS channelId,SUM(CASE WHEN type='play_start' THEN 1 ELSE 0 END) AS starts,SUM(CASE WHEN type='watch_tick' THEN value ELSE 0 END) AS watchSeconds,MAX(CASE WHEN type='viewer_snapshot' THEN value ELSE 0 END) AS peakViewers FROM events WHERE ts>? AND channel_id<>'all' GROUP BY channel_id ORDER BY starts DESC LIMIT 10",since).toArray();
   const active=this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE last_seen>?",now-55000).one().n;
   const peak=this.ctx.storage.sql.exec("SELECT MAX(value) AS peak FROM events WHERE ts>? AND type='global_snapshot'",since).one().peak||0;
   return Response.json({ok:true,window:"24h",generatedAt:new Date(now).toISOString(),activeViewers:Number(active),peakConcurrent:Number(peak),byType,topChannels});
  }
  return new Response("Not found",{status:404});
 }
 async alarm(){const now=Date.now();this.ctx.storage.sql.exec("DELETE FROM sessions WHERE last_seen<?",now-90000);this.ctx.storage.sql.exec("DELETE FROM events WHERE ts<?",now-172800000);await this.ctx.storage.setAlarm(now+900000);}
}
export default {async fetch(request,env){
 const origin=request.headers.get("Origin")||"";
 const path=new URL(request.url).pathname;const publicRead=request.method==="GET"&&(path==="/health"||path==="/stats");if(!publicRead&&origin!==SITE&&!ALLOWED.test(origin))return new Response("Forbidden",{status:403});
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers:{"access-control-allow-origin":origin,"access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type","vary":"Origin"}});
 const u=new URL(request.url),stub=env.ANALYTICS.get(env.ANALYTICS.idFromName("vistora-live-global"));
 const method=request.method.toUpperCase();const forwarded=new Request("https://analytics.internal"+u.pathname+u.search,{method,headers:request.headers,body:method==="GET"||method==="HEAD"?undefined:request.body});const response=await stub.fetch(forwarded);
 const h=new Headers(response.headers);h.set("access-control-allow-origin",origin);h.set("access-control-allow-methods","GET,POST,OPTIONS");h.set("access-control-allow-headers","content-type");h.set("vary","Origin");
 return new Response(response.body,{status:response.status,headers:h});
}};