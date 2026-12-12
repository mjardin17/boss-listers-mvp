import { useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

export default function BuddyLive() {
  const [messages, setMessages] = useState([]), [text, setText] = useState(""), [alerts, setAlerts] = useState([]), [error, setError] = useState("");
  const seen = useRef(new Set());
  async function refresh() {
    try { const r = await authedFetch("/api/buddy/live-alerts"); const j = await r.json(); if (!j.ok) return;
      const fresh = (j.alerts || []).filter(a => !seen.current.has(a.id));
      fresh.forEach(a => seen.current.add(a.id));
      if (fresh.length) { try { const C = window.AudioContext || window.webkitAudioContext; if (C) { const c = new C(), o = c.createOscillator(), g = c.createGain(); o.connect(g);g.connect(c.destination);o.frequency.value=740;g.gain.value=.06;o.start();o.stop(c.currentTime+.18); } } catch {}
        if ("Notification" in window && Notification.permission === "granted") fresh.forEach(a => new Notification("BossListers · " + a.type, { body: a.text })); }
      setAlerts(old => [...fresh, ...old].slice(0, 100));
    } catch { setError("Alerts could not refresh. Check your connection."); }
  }
  useEffect(() => { refresh(); const id = setInterval(refresh, 60000); return () => clearInterval(id); }, []);
  async function send(e) { e.preventDefault(); const q=text.trim(); if(!q)return; const next=[...messages,{role:"user",text:q}];setMessages(next);setText("");setError("");
    try { const r=await authedFetch("/api/buddy/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({messages:next,page:"buddy-live",preferLocal:true})});const j=await r.json();if(!j.ok)throw new Error(j.error);setMessages([...next,{role:"buddy",text:j.reply}]);if(j.workflow==="variation"||j.workflow==="photo_listing")window.location.assign("/command");else if(typeof j.navigate==="string"&&j.navigate.startsWith("/")&&!j.navigate.startsWith("//"))window.location.assign(j.navigate);if(j.actions?.length)setAlerts(old=>[{id:`action-${Date.now()}`,type:"approval",text:j.actions.map(a=>a.summary).join(" · ")},...old]); }
    catch(e){setError(e.message||"Buddy could not answer.");}
  }
  return <main style={{maxWidth:760,margin:"auto",padding:20,fontFamily:"system-ui",color:"#f4f0e8",background:"#101827",minHeight:"100vh"}}><h1>Buddy Live</h1><p>Keep this page open. Alerts refresh every minute.</p><button onClick={()=>{if("Notification" in window)Notification.requestPermission();}}>Turn on browser notifications</button>
    <section aria-label="Buddy chat" style={{marginTop:20}}>{messages.map((m,i)=><p key={i}><b>{m.role==="user"?"You":"Buddy"}:</b> {m.text}</p>)}<form onSubmit={send} style={{display:"flex",gap:8}}><input value={text} onChange={e=>setText(e.target.value)} placeholder="Ask Buddy" style={{flex:1,minHeight:48,padding:12}}/><button style={{minHeight:48}}>Send</button></form>{error&&<p role="alert">{error}</p>}</section>
    <h2>Alerts</h2>{alerts.length?alerts.map(a=><article key={a.id} style={{padding:12,borderBottom:"1px solid #354052"}}><b>{a.type}</b> · {a.text}</article>):<p>No new alerts yet.</p>}
  </main>;
}
