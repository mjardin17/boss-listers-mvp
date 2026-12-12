import { useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import BuddyBuyerReplies from "../components/BuddyBuyerReplies";

export default function BuddyLive() {
  const [messages, setMessages] = useState([]), [text, setText] = useState(""), [alerts, setAlerts] = useState([]), [pending, setPending] = useState([]), [error, setError] = useState("");
  const seen = useRef(new Set());
  const morningLoaded = useRef(false);
  async function refresh() {
    try { const r = await authedFetch("/api/buddy/live-alerts"); const j = await r.json(); if (!j.ok) return;
      const fresh = (j.alerts || []).filter(a => !seen.current.has(a.id));
      fresh.forEach(a => seen.current.add(a.id));
      if (fresh.length) { try { const C = window.AudioContext || window.webkitAudioContext; if (C) { const c = new C(), o = c.createOscillator(), g = c.createGain(); o.connect(g);g.connect(c.destination);o.frequency.value=740;g.gain.value=.06;o.start();o.stop(c.currentTime+.18); } } catch {}
        if ("Notification" in window && Notification.permission === "granted") fresh.forEach(a => new Notification("BossListers · " + a.type, { body: a.text })); }
      setAlerts(old => [...fresh, ...old].slice(0, 100));
    } catch { setError("Alerts could not refresh. Check your connection."); }
  }
  useEffect(() => { refresh(); const id = setInterval(refresh, 60000); if(!morningLoaded.current){morningLoaded.current=true;authedFetch("/api/buddy/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode:"morning_money",page:"buddy-live"})}).then(r=>r.json()).then(j=>{if(j.ok&&j.reply)setMessages(old=>old.length?old:[{role:"buddy",text:j.reply}]);}).catch(()=>{});} return () => clearInterval(id); }, []);
  async function confirmAction(card) { setPending(old=>old.map(x=>x.id===card.id?{...x,state:"working"}:x)); try { const r=await authedFetch("/api/buddy/confirm",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:card.action})});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||j.message||"That action did not complete.");setPending(old=>old.map(x=>x.id===card.id?{...x,state:"done",result:j.message||"Confirmed."}:x));setMessages(old=>[...old,{role:"buddy",text:j.message||"Confirmed."}]); } catch(e) { setPending(old=>old.map(x=>x.id===card.id?{...x,state:"failed",result:e.message}:x)); } }
  async function send(e) { e.preventDefault(); const q=text.trim(); if(!q)return; const next=[...messages,{role:"user",text:q}];setMessages(next);setText("");setError("");
    try { const r=await authedFetch("/api/buddy/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({messages:next,page:"buddy-live",preferLocal:true})});const j=await r.json();if(!j.ok)throw new Error(j.error);setMessages([...next,{role:"buddy",text:j.reply}]);if(j.workflow==="variation"||j.workflow==="photo_listing")window.location.assign("/command");else if(typeof j.navigate==="string"&&j.navigate.startsWith("/")&&!j.navigate.startsWith("//"))window.location.assign(j.navigate);if(j.actions?.length)setPending(old=>[...old,...j.actions.map((action,i)=>({id:`action-${Date.now()}-${i}`,action,state:"ask"}))]); }
    catch(e){setError(e.message||"Buddy could not answer.");}
  }
  return <main style={{maxWidth:760,margin:"auto",padding:20,fontFamily:"system-ui",color:"#f4f0e8",background:"#101827",minHeight:"100vh"}}><h1>Buddy Live</h1><p>Keep this page open. Alerts refresh every minute.</p><button onClick={()=>{if("Notification" in window)Notification.requestPermission();}}>Turn on browser notifications</button>
    <section aria-label="Buddy chat" style={{marginTop:20}}>{messages.map((m,i)=><p key={i}><b>{m.role==="user"?"You":"Buddy"}:</b> {m.text}</p>)}<form onSubmit={send} style={{display:"flex",gap:8}}><input value={text} onChange={e=>setText(e.target.value)} placeholder="Ask Buddy" style={{flex:1,minHeight:48,padding:12}}/><button style={{minHeight:48}}>Send</button></form>{error&&<p role="alert">{error}</p>}{pending.map(card=><article key={card.id} style={{marginTop:12,padding:12,border:"1px solid #d6a441",borderRadius:8}}><b>Needs your yes</b><p>{card.action.summary}</p>{card.state==="ask"&&<><button onClick={()=>confirmAction(card)}>Confirm this action</button><button onClick={()=>setPending(old=>old.filter(x=>x.id!==card.id))} style={{marginLeft:8}}>Not now</button></>}{card.state==="working"&&<p>Working…</p>}{card.result&&<p role="status">{card.result}</p>}</article>)}</section>
    <BuddyBuyerReplies />
    <h2>Alerts</h2>{alerts.length?alerts.map(a=><article key={a.id} style={{padding:12,borderBottom:"1px solid #354052"}}><b>{a.type}</b> · {a.text}{a.type==="sold"&&a.orderId&&<div><button onClick={()=>setText(`A real sale just came in for order ${a.orderId}. Use short_suggestion to find a similar active item and offer a private Short draft.`)}>Offer a Short for a similar item</button></div>}</article>):<p>No new alerts yet.</p>}
  </main>;
}
