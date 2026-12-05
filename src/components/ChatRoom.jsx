import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Send, Users, MessageCircle } from 'lucide-react';
import './ChatRoom.css';
function sessionNickname(){try{return localStorage.getItem('zest_nickname')||'';}catch{return '';}}
export default function ChatRoom({channelId,title,onViewersChange}){
 const [open,setOpen]=useState(true),[nickname,setNickname]=useState(sessionNickname),[nicknameDraft,setNicknameDraft]=useState(''),[draft,setDraft]=useState(''),[messages,setMessages]=useState([]),[viewers,setViewers]=useState(0),[status,setStatus]=useState('Connecting…'),[error,setError]=useState('');
 const socketRef=useRef(null),listRef=useRef(null);
 useEffect(()=>{
  if(!channelId)return undefined;let closed=false;const scheme=location.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(scheme+'//'+location.host+'/ws?channel='+encodeURIComponent(String(channelId)));socketRef.current=socket;setStatus('Connecting…');
  socket.onopen=()=>{if(!closed)setStatus('Connected');};
  socket.onmessage=event=>{if(closed)return;try{const data=JSON.parse(event.data);if(data.type==='presence'){const count=Number(data.viewers)||0;setViewers(count);onViewersChange?.(count);}else if(data.type==='history')setMessages(Array.isArray(data.messages)?data.messages.slice(-80):[]);else if(data.type==='chat')setMessages(prev=>[...prev.filter(x=>x.id!==data.message.id),data.message].slice(-80));else if(data.type==='error')setError(data.message||'Chat message rejected');}catch{}};
  socket.onerror=()=>{if(!closed)setStatus('Chat reconnecting…');};socket.onclose=()=>{if(!closed)setStatus('Disconnected · reopen channel to reconnect');};
  return()=>{closed=true;socketRef.current=null;try{socket.close();}catch{}};
 },[channelId]);
 useEffect(()=>{if(listRef.current)listRef.current.scrollTop=listRef.current.scrollHeight;},[messages,open]);
 const saveNickname=value=>{const clean=value.trim().replace(/[<>]/g,'').slice(0,24);if(clean.length<2){setError('Nickname must contain at least 2 characters.');return;}setNickname(clean);setNicknameDraft('');setError('');try{localStorage.setItem('zest_nickname',clean);}catch{}};
 const send=()=>{const body=draft.trim(),name=nickname.trim();if(!body||body.length>400||!name||socketRef.current?.readyState!==WebSocket.OPEN)return;socketRef.current.send(JSON.stringify({type:'chat',nickname:name,body}));setDraft('');};
 return <section className={'jok-chat zest-chat '+(open?'is-open':'is-closed')}>
  <button className="jok-chat-toggle" onClick={()=>setOpen(v=>!v)} aria-expanded={open}><span className="jok-chat-title"><MessageCircle size={17}/> LIVE CHAT <small>{title||'Channel'}</small></span><span className="jok-chat-toggle-right"><span className="jok-chat-viewers"><Users size={14}/>{viewers} watching</span>{open?<ChevronUp size={18}/>:<ChevronDown size={18}/>}</span></button>
  {open&&<div className="jok-chat-body"><div className="jok-chat-toolbar"><span className={status==='Connected'?'online':''}><i/> {status}</span><span>Nickname only · Be respectful</span></div>
   {!nickname&&<form className="jok-chat-nickname" onSubmit={e=>{e.preventDefault();saveNickname(nicknameDraft);}}><label>Choose a nickname to join the conversation</label><div><input value={nicknameDraft} onChange={e=>setNicknameDraft(e.target.value)} maxLength="24" minLength="2" placeholder="Your nickname" required/><button type="submit">Join chat</button></div></form>}
   <div className="jok-chat-messages" ref={listRef}>{messages.length===0?<div className="jok-chat-empty"><MessageCircle size={24}/><strong>Start the conversation</strong><span>Say hello to everyone watching</span></div>:messages.map(message=><article className="jok-chat-message" key={message.id}><div><strong>{message.nickname}</strong><time>{new Date(message.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</time></div><p>{message.body}</p></article>)}</div>
   {nickname&&<div className="jok-chat-compose"><div className="jok-chat-send-row"><input value={draft} maxLength="400" onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();}}} placeholder="Write a message…"/><button type="button" onClick={send} disabled={!draft.trim()||status!=='Connected'} aria-label="Send message"><Send size={17}/></button></div><button className="jok-chat-change-name" type="button" onClick={()=>{setNickname('');try{localStorage.removeItem('zest_nickname');}catch{}}}>Change nickname</button></div>}
   {error&&<p className="jok-chat-error">{error}</p>}
  </div>}
 </section>;
}
