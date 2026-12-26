"use client";

// One-thumb phone controls for the existing Boss Buddy and Buddy Lounge APIs.
import { useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import { shrinkPhoto, fileToBase64 } from "../lib/shrinkPhoto";
import { processPhotoChunks } from "../lib/buddy/photoBatch";
import { useRouter } from "next/router";
import BuddyBrowser from "./BuddyBrowser";
import BuddyMessageExtras, { ClearChatButton } from "./BuddyMessageExtras";
import { useBuddyChat, startChat, setMessages, setCards, sendMessage, confirmCard as runCard, clearChat } from "../lib/buddy/chatClient";
import { safePath } from "../lib/buddy/pageTrail";

const C = { bg: "#0c121c", panel: "#141a24", raised: "#1b2330", ink: "#eef2f7", muted: "#98a6b8", amber: "#f2b632", green: "#6fbf8e", red: "#e8917f" };
const button = { minHeight: 52, border: 0, borderRadius: 12, padding: "12px 16px", fontSize: 16, fontWeight: 700, touchAction: "manipulation", cursor: "pointer" };

async function apiJson(url, options) {
  const response = await authedFetch(url, options);
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok === false) throw new Error(json.error || "That request did not work.");
  return json;
}

const hello = { role: "buddy", text: "Hi. Ask me to do something, or ask what's waiting in the Lounge. I'll show a confirmation before changing anything. I never post or list from Command." };
// Private draft/Lounge actions /api/buddy/confirm allows from Command (never selling-site posts).
const canRunHere = (card) =>
  ["lounge_action", "set_price", "add_draft_photos", "draft_edit", "combine_lounge_group", "save_variation_draft", "group_draft_edit", "approve_draft", "lot_create", "lot_edit"].includes(card.type) &&
  !(card.type === "group_draft_edit" && card.action?.operation === "deleteVariationDraft");

export default function CommandDesk() {
  const router = useRouter();
  const { messages, cards, shown, working, trouble } = useBuddyChat();
  const [draft, setDraft] = useState("");
  const [models, setModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [modelNote, setModelNote] = useState("");
  const [lounge, setLounge] = useState(null);
  const [loungeError, setLoungeError] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [muted, setMuted] = useState(false);
  const endRef = useRef(null);
  const recognitionRef = useRef(null);
  const photoInputRef = useRef(null);
  const photosRef = useRef({});
  const cursorRef = useRef(Date.now());
  const seenRef = useRef({});

  useEffect(() => {
    startChat();
    apiJson("/api/local-ai/models").then((data) => {
      setModels(data.models || []);
      setModelNote(data.note || (data.models?.length ? "Installed on your BossListers PC" : "No local Ollama models found"));
    }).catch(() => setModelNote("Ollama is not reachable from the BossListers PC"));
    apiJson("/api/buddy/lounge").then(setLounge).catch((error) => setLoungeError(error.message));
    try {
      const seen = JSON.parse(sessionStorage.getItem("command_lounge_seen") || "{}");
      seenRef.current = seen;
      cursorRef.current = Number(sessionStorage.getItem("command_lounge_cursor")) || Date.now();
    } catch {}
    const timer = setInterval(async () => {
      try {
        const data = await apiJson(`/api/buddy/lounge-updates?since=${encodeURIComponent(cursorRef.current)}`);
        cursorRef.current = Number(data.now) || Date.now();
        try { sessionStorage.setItem("command_lounge_cursor", String(cursorRef.current)); } catch {}
        const fresh = (data.updates || []).filter((item) => seenRef.current[item.id] !== item.updatedAt);
        for (const item of data.updates || []) seenRef.current[item.id] = item.updatedAt;
        try { sessionStorage.setItem("command_lounge_seen", JSON.stringify(seenRef.current)); } catch {}
        if (fresh.length) setMessages((list) => [...list, ...fresh.map((item) => ({ role: "buddy", text: item.kind === "finished" ? `${item.title} finished the Lounge queue and is ready for your review. Nothing was posted.` : `${item.title} needs your attention in the Lounge (${item.status}). Nothing was posted.` }))]);
        const summary = await apiJson("/api/buddy/lounge");
        setLounge(summary);
        setLoungeError("");
      } catch { /* best effort refresh; the chat can still be used */ }
    }, 15000);
    return () => {
      clearInterval(timer);
      recognitionRef.current?.stop?.();
      if (typeof window !== "undefined") window.speechSynthesis?.cancel?.();
    };
  }, []);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [messages, cards, busy]);

  function speak(text) {
    if (muted || typeof window === "undefined" || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.rate = 1;
    window.speechSynthesis.speak(utterance);
  }

  async function pickVariationPhotos(files) {
    const picked = Array.from(files || []);
    if (picked.length < 2) { setMessages((list) => [...list, { role: "buddy", text: "Choose at least two photos for a variation listing." }]); return; }
    if (picked.length > 1000) { setMessages((list) => [...list, { role: "buddy", text: "That exceeds the 1,000-photo practical batch limit. Please split it into smaller batches." }]); return; }
    const id = `variation-${Date.now()}`;
    const shots = [];
    setCards((list) => [...list, { id, type: "variation_setup", summary: `Preparing ${picked.length} photos`, progress: { completed: 0, total: picked.length, percent: 0 }, phase: "preparing", state: "working" }]);
    try {
      for (let i=0;i<picked.length;i++) { const small = await shrinkPhoto(picked[i]); shots.push({ base64: await fileToBase64(small), mime: small.type || "image/jpeg" }); setCards(list=>list.map(c=>c.id===id?{...c,progress:{completed:i+1,total:picked.length,percent:Math.round((i+1)/picked.length*100)},summary:`Preparing ${i+1} of ${picked.length} photos`}:c)); }
      photosRef.current[id] = shots;
      setMessages((list) => [...list, { role: "user", text: `Attached ${shots.length} photos.` }, { role: "buddy", text: "I will compare all photos, group the same physical items regardless of order, tag each shot, and flag blur or duplicates. You can correct any group in chat." }]);
      setCards((list) => list.map(c=>c.id===id?{...c,summary:`${shots.length} photos ready for automatic grouping`,progress:null,phase:null,state:"ask"}:c));
    } catch { setCards(list=>list.map(c=>c.id===id?{...c,state:"failed",phase:"preparing",summary:"Photo preparation failed. Reattach the batch.",result:"No photos analyzed."}:c)); setMessages((list) => [...list, { role: "buddy", text: "I could not prepare those photos. Try smaller or fewer images." }]); }
  }

  async function readVariationPhotos(card) {
    const shots = photosRef.current[card.id]; if (!shots) return;
    let completedChunkResults=card.chunkResults||[];
    try {
      const processed=await processPhotoChunks({photos:shots,initialResults:card.chunkResults||[],analyzeChunk:async(chunk)=>apiJson("/api/buddy/variation",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"analyze_chunk",photos:chunk.map(p=>({index:p.index,imageBase64:p.base64,mediaType:p.mime}))})}),onProgress:p=>setCards(list=>list.map(c=>c.id===card.id?{...c,state:"working",phase:"analyzing",chunkResults:card.chunkResults,progress:{...p,percent:Math.round(p.completed/Math.max(1,p.total)*100)},summary:`Analyzed ${p.completed} of ${p.total} photos`}:c))});
      completedChunkResults=processed.chunkResults;
      setCards(list=>list.map(c=>c.id===card.id?{...c,state:"working",phase:"grouping",chunkResults:processed.chunkResults,progress:{completed:shots.length,total:shots.length,percent:100},summary:`Matching physical items across ${shots.length} photos...`}:c));
      const data=await apiJson("/api/buddy/variation",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"group",analyses:processed.analyses})});
      setCards(list=>list.map(c=>c.id===card.id?{...c,type:"variation_review",draft:data.draft,analyses:data.analyses,chunkResults:processed.chunkResults,progress:null,phase:null,summary:data.reply,state:"ask"}:c));
      setMessages(list=>[...list,{role:"buddy",text:data.reply}]);
    } catch(e) { setCards(list=>list.map(c=>c.id===card.id?{...c,state:"failed",phase:e.failedChunk!=null?"analyzing":"grouping",chunkResults:e.chunkResults||completedChunkResults,progress:{completed:e.completed||0,total:e.total||shots.length,percent:Math.round((e.completed||0)/Math.max(1,shots.length)*100)},result:`${e.message} Tap Resume; finished chunks will be skipped.`}:c)); }
  }

  async function saveVariationDraft(card) {
    const shots = photosRef.current[card.id]; if (!shots) return;
    setCards((list) => list.map((c) => c.id === card.id ? { ...c, state: "working" } : c));
    try { const groups=[];const d=card.draft;
      for(const option of d.options){const indexes=Array.isArray(option.photoIndexes)?option.photoIndexes:[];const ordered=[...indexes].sort((a,b)=>a===option.mainPhotoIndex?-1:b===option.mainPhotoIndex?1:a-b);const urls=[];for(const index of ordered){const photo=shots[index];if(!photo)throw new Error(`Photo ${index+1} is missing; attach the batch again.`);const r=await authedFetch("/api/uploads/image",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({imageBase64:photo.base64,imageMediaType:photo.mime,imageFilename:"variation-photo.jpg"})});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||"Photo upload failed");urls.push(j.url)}groups.push(urls)}
      const payload={parent:{title:d.title,description:d.description,condition:d.condition,category:d.category,image_urls:groups.flat()},variations:d.options.map((o,i)=>({name:o.name,price:o.price,quantity:o.quantity,condition:o.condition||d.condition,image_urls:groups[i]||[],attributes:{size:o.size,color:o.color}})),buying:{multiPick:false,bundles:[],lotSwitch:true}};
      const result=await apiJson("/api/listings/variation-drafts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      setCards((list)=>list.map((c)=>c.id===card.id?{...c,state:"done",result:`Saved private multi-variation draft ${result.parent_sku}. Nothing is live.`}:c));
    }catch(e){setCards((list)=>list.map((c)=>c.id===card.id?{...c,state:"failed",result:e.message}:c))}
  }

  async function submitCommand(value = draft) {
    const text = String(value || "").trim();
    if (!text || busy || working) return;
    setDraft("");
    setBusy(true);
    const reviewCard=cards.find(card=>card.type==="variation_review"&&card.state==="ask"&&card.draft);
    if(reviewCard){
      setMessages((list) => [...list, { role: "user", text }]);
      try{const grouping=/\b(move|group|combine|merge|split|separate|photo\s*\d+.*option|option\s*\d+.*photo)\b/i.test(text);const data=await apiJson("/api/buddy/variation",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(grouping&&reviewCard.analyses?{action:"group",analyses:reviewCard.analyses,correction:text}:{action:"edit",draft:reviewCard.draft,instruction:text})});setCards(list=>list.map(c=>c.id===reviewCard.id?{...c,draft:data.draft,analyses:data.analyses||c.analyses,summary:data.reply||"Updated the variation draft. Review it before saving."}:c));setMessages(list=>[...list,{role:"buddy",text:data.reply||"Updated the variation draft."}]);}
      catch(error){setMessages(list=>[...list,{role:"buddy",text:error.message||"I couldn't update that variation draft."}]);}finally{setBusy(false)}return;
    }
    try {
      const data = await sendMessage(text, { page: "/command", localModel: selectedModel || undefined });
      if (data?.message) speak(data.message.text);
      // Set only when Josh clearly asked to go somewhere.
      if (safePath(data?.navigate)) router.push(data.navigate);
    } finally { setBusy(false); }
  }

  function startMic() {
    if (listening || busy) return;
    const Recognition = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!Recognition) { setVoiceError("Speech input is not supported by this browser. Type your command instead."); return; }
    setVoiceError("");
    const recognition = new Recognition();
    recognitionRef.current = recognition;
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => setListening(true);
    recognition.onerror = () => { setListening(false); setVoiceError("I couldn't hear that. Try again or type it."); };
    recognition.onend = () => setListening(false);
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) submitCommand(transcript);
    };
    try { recognition.start(); } catch { setListening(false); setVoiceError("Microphone unavailable. Check browser permission, then try again."); }
  }

  function proposeApprove(item) {
    const action = { type: "lounge_action", operation: "approve", intakeId: item.id, title: item.title, summary: item.stage === "review" ? `Approve “${item.title}” in the Buddy Lounge. Its draft stays private; nothing will be posted.` : `Approve the current step for “${item.title}” and let the Lounge continue. Nothing will be posted.` };
    setCards((list) => [...list, { id: `lounge-${Date.now()}`, at: Date.now(), type: action.type, action, summary: action.summary, state: "ask" }]);
    setMessages((list) => [...list, { role: "buddy", text: `Please check the confirmation card for ${item.title}. I won't change it until you say yes.` }]);
  }

  async function confirmCard(card) {
    const data = await runCard(card, { commandMode: true });
    if (data) speak(data.message || data.error || "Done.");
    apiJson("/api/buddy/lounge").then(setLounge).catch(() => {});
  }

  const waiting = lounge?.summary?.waitingOnJosh || [];
  const label = (value) => String(value || "").replaceAll("_", " ");

  return (
    <section aria-label="Phone command center" style={{ background: C.panel, border: "1px solid #263243", borderRadius: 18, padding: 14, margin: "0 0 18px", boxShadow: "0 8px 30px rgba(0,0,0,.22)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
        <h2 style={{ fontSize: 20, margin: 0 }}>AI Command</h2>
        <a href="/buddy-live" style={{ color: C.amber, padding: 12, fontWeight: 700 }}>Buddy Live</a>
        <a href="/mission" style={{ color: C.amber, padding: 12, fontWeight: 700 }}>Mission</a>
        <a href="/buddy-memory" style={{ color: C.amber, padding: 12, fontWeight: 700 }}>Memory</a>
        <button type="button" onClick={() => setMuted((v) => !v)} aria-pressed={muted} style={{ ...button, background: C.raised, color: C.ink }}>{muted ? "🔇 Muted" : "🔊 Read aloud"}</button>
      </div>

      <div style={{ background: C.bg, borderRadius: 14, padding: 12, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
          <strong style={{ fontSize: 16 }}>Buddy Lounge</strong>
          <button type="button" onClick={() => apiJson("/api/buddy/lounge").then(setLounge).catch((e) => setLoungeError(e.message))} style={{ ...button, minHeight: 48, padding: "9px 12px", background: C.raised, color: C.ink }}>Refresh</button>
        </div>
        {loungeError ? <p role="status" style={{ color: C.red, margin: "8px 0 0" }}>{loungeError}</p> : lounge ? (
          <>
            <p style={{ margin: "8px 0", color: C.muted, fontSize: 13 }}>Stages: {Object.entries(lounge.summary?.byStage || {}).map(([k,v]) => `${label(k)} ${v}`).join(" · ") || "none"}</p>
            <p style={{ margin: "4px 0 8px", color: C.muted, fontSize: 13 }}>Statuses: {Object.entries(lounge.summary?.byStatus || {}).map(([k,v]) => `${label(k)} ${v}`).join(" · ") || "none"}</p>
            {waiting.length ? <div style={{ display: "grid", gap: 7 }}>
              {waiting.slice(0, 8).map((item) => <div key={item.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, background: C.raised, borderRadius: 10, padding: 9 }}>
                <span style={{ minWidth: 0 }}><b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>{item.title}</b><small style={{ color: C.muted }}>{label(item.status)} · {label(item.stage)}{item.price != null ? ` · $${item.price}` : ""}</small></span>
                {item.status === "needs_ok" && <button type="button" onClick={() => proposeApprove(item)} style={{ ...button, background: C.amber, color: C.bg, minHeight: 48, padding: "9px 12px", flex: "none" }}>Approve…</button>}
              </div>)}
            </div> : <p style={{ margin: "8px 0 0", color: C.green }}>Nothing waiting on you.</p>}
          </>
        ) : <p style={{ margin: "8px 0 0", color: C.muted }}>Loading Lounge…</p>}
      </div>

      <BuddyBrowser />
      <label htmlFor="command-model" style={{ display: "block", color: C.muted, fontSize: 13, marginBottom: 5 }}>Model · {modelNote || "checking local Ollama…"}</label>
      <select id="command-model" value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)} style={{ width: "100%", minHeight: 52, padding: 10, marginBottom: 10, borderRadius: 10, border: "1px solid #334155", background: C.bg, color: C.ink, fontSize: 16 }}>
        <option value="">Auto · free model chain</option>
        {models.map((model) => <option key={model} value={model}>Local · {model}</option>)}
      </select>

      <div aria-live="polite" style={{ maxHeight: "38vh", overflowY: "auto", background: C.bg, borderRadius: 14, padding: 10, display: "grid", gap: 8 }}>
        {(messages.length ? messages : [hello]).map((message, i) => <div key={message.id || i} style={{ justifySelf: message.role === "user" ? "end" : "start", maxWidth: "92%", background: message.role === "user" ? "#554312" : C.raised, borderRadius: 12, padding: "10px 12px", lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {message.text}{message.provider && <small style={{ display: "block", color: C.muted, marginTop: 4 }}>{message.provider}{message.model ? ` / ${message.model}` : ""}</small>}
          <BuddyMessageExtras message={message} onSend={submitCommand} busy={busy || working} />
        </div>)}
        {shown.filter((card) => (card.action || card.type?.startsWith("variation_"))).map((card) => <div key={card.id} style={{ border: `1px solid ${C.amber}`, borderRadius: 12, padding: 12, background: C.raised }}>
          <b>{["variation_setup", "variation_review"].includes(card.type) ? "Variation photos · private draft" : card.type === "variation_ebay_action" ? "eBay variation listing" : "Check this change"}</b><p style={{ margin: "6px 0 10px", lineHeight: 1.4 }}>{card.summary}</p>
          {card.progress && <div style={{ margin: "8px 0" }}><progress value={card.progress.percent||0} max="100" style={{width:"100%",height:16}}/><small style={{display:"block",color:C.muted}}>{card.progress.completed}/{card.progress.total} photos · {card.phase==="grouping"?"matching same physical items":`${card.progress.percent}%`}</small></div>}
          {card.type === "variation_setup" && (card.state === "ask" || (card.state === "failed" && card.phase !== "preparing")) && <div style={{ display: "grid", gap: 8 }}><p>Buddy will match the same physical item across the whole batch, independent of order.</p><button type="button" onClick={() => readVariationPhotos(card)} style={{ ...button, background: C.amber, color: C.bg }}>{card.state === "failed" ? "Resume failed chunk" : "Analyze and group photos"}</button></div>}
          {card.type === "variation_review" && card.state === "ask" && <div><ul>{card.draft.options.map((o,i)=><li key={i}>{i+1}. {o.name} · size {o.size||"unknown"} · color {o.color||"unknown"} · condition {o.condition||card.draft.condition}<small style={{display:"block",color:C.muted}}>{(o.photoDetails||[]).map(p=>`#${p.index+1} ${p.role}${p.blurry?" · blurry":""}${p.duplicateOf!=null?` · duplicate of #${p.duplicateOf+1}`:""}${p.index===o.mainPhotoIndex?" · main":""}`).join(" · ")}</small></li>)}</ul><button type="button" onClick={() => saveVariationDraft(card)} style={{ ...button, background: C.amber, color: C.bg }}>Yes, save private draft</button><button type="button" onClick={() => setCards((list) => list.map((x) => x.id === card.id ? { ...x, state: "cancelled" } : x))} style={{ ...button, background: C.bg, color: C.ink, marginLeft: 8 }}>Cancel</button></div>}
          {!["variation_setup", "variation_review"].includes(card.type) && card.state === "ask" && !canRunHere(card) && <p style={{ color: C.muted, margin: "0 0 8px" }}>I can't post or list anything from Command. Nothing was posted. You can approve this one in Buddy Live.</p>}
          {!["variation_setup", "variation_review"].includes(card.type) && card.state === "ask" && <div style={{ display: "flex", gap: 8 }}>
            {canRunHere(card)
              ? <button type="button" onClick={() => confirmCard(card)} style={{ ...button, background: C.amber, color: C.bg, flex: 1 }}>Yes, confirm</button>
              : <button type="button" onClick={() => router.push("/buddy-live")} style={{ ...button, background: C.amber, color: C.bg, flex: 1 }}>Open Buddy Live</button>}
            <button type="button" onClick={() => setCards((list) => list.map((x) => x.id === card.id ? { ...x, state: "cancelled" } : x))} style={{ ...button, background: C.bg, color: C.ink }}>Cancel</button>
          </div>}
          {card.state === "working" && <p role="status">Working…</p>}
          {card.state === "done" && <p style={{ color: C.green, marginBottom: 0 }}>{card.result}</p>}
          {card.state === "failed" && <p style={{ color: C.red, marginBottom: 0 }}>{card.result}</p>}
        </div>)}
        {(busy || working) && <p role="status" style={{ color: C.muted, margin: 0 }}>Working on it…</p>}
        {trouble && <p role="status" style={{ color: C.red, margin: 0, fontSize: 13 }}>{trouble}</p>}
        <div ref={endRef} />
      </div>
      {voiceError && <p role="status" style={{ color: C.red, fontSize: 13, margin: "8px 2px" }}>{voiceError}</p>}
      <form onSubmit={(event) => { event.preventDefault(); submitCommand(); }} style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <input ref={photoInputRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const files=[...(e.target.files||[])];e.target.value="";pickVariationPhotos(files); }} />
        <button type="button" aria-label="Attach up to 50 variation photos" disabled={busy} onClick={() => photoInputRef.current?.click()} style={{ ...button, background: C.raised, color: C.ink, padding: "8px 12px" }}>📷</button>
        <input aria-label="Command for Buddy" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Tell your AI what to do…" style={{ minWidth: 0, flex: 1, minHeight: 56, borderRadius: 14, padding: "10px 14px", fontSize: 17, color: C.ink, background: C.bg, border: "1px solid #334155" }} />
        <button type="button" aria-label={listening ? "Listening" : "Speak command"} onClick={startMic} disabled={busy} style={{ ...button, width: 56, padding: 0, fontSize: 22, background: listening ? C.red : C.raised, color: C.ink }}>{listening ? "◼" : "🎙"}</button>
        <button type="submit" disabled={busy || working || !draft.trim()} style={{ ...button, background: C.amber, color: C.bg, opacity: busy || working || !draft.trim() ? .55 : 1 }}>Send</button>
      </form>
      <ClearChatButton onClear={clearChat} style={{ ...button, minHeight: 44, padding: "8px 14px", marginTop: 8, fontSize: 14, background: C.raised, color: C.muted }} />
      <p style={{ margin: "8px 2px 0", color: C.muted, fontSize: 12 }}>Private commands only. No selling-site posts or listings from this screen.</p>
    </section>
  );
}
