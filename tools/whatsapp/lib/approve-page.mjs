// The approve page: GET /approve?id=<id>&k=<key>[&do=reject] on the watcher, which the cockpit's proxy
// serves as /api/whatsapp/approve, the address in the draft's Telegram message. Opening it never decides
// anything: it reads the draft (only with the right key) and shows it, and only a tap on Approve or
// Reject posts the decision. Its addresses are relative: next to the page at the loopback port
// (/drafts/<id>), and under the proxy's /api/whatsapp/w/ in the cockpit (dashboard/src/lib/whatsapp.ts).
//
// Small and inline (under 4 KB, nothing external) for the slow road from Malaysia. The chat, the sender
// and the text go in as text, never as HTML. The CSP allows exactly this page's script and style by their
// hashes, and the page sends no Referer, since its own address holds the key.
import { createHash } from "node:crypto";

const STYLE = `[hidden]{display:none!important}body{font:16px/1.5 system-ui,-apple-system,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem}h1{font-size:1.2rem;margin:0;overflow-wrap:anywhere}#m{opacity:.7;margin:.2rem 0 1rem;font-size:.9rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;background:rgba(127,127,127,.12);padding:.75rem 1rem;border-radius:8px}button{font:inherit;padding:.6rem 1.1rem;border-radius:8px;border:1px solid rgba(127,127,127,.5);background:none;color:inherit;margin:.5rem .5rem 0 0}.hi{background:#1a7f37;border-color:#1a7f37;color:#fff}#r.hi{background:#c62828;border-color:#c62828}`;

const SCRIPT = `const $=i=>document.getElementById(i),q=new URLSearchParams(location.search),id=q.get("id")||"",k=q.get("k")||"";
const api=(/\\/api\\/whatsapp\\/approve$/.test(location.pathname)?"w/":"")+"drafts/"+id;
const SAY={pending:"Waiting for your answer.",approved:"Sending it now.",sent:"Sent",failed:"Not sent: ",rejected:"Skipped: it won't be sent.",expired:"Expired: nothing was sent.",refused:"Refused: "};
const say=t=>{$("s").textContent=t};
const time=t=>new Date(t).toLocaleString([],{dateStyle:"medium",timeStyle:"short"});
function show(d){
  $("h").textContent="WhatsApp → "+d.chat;
  $("m").textContent="From "+d.from+", "+time(d.createdAt);
  $("t").textContent=d.text;$("t").hidden=false;
  say((SAY[d.status]||d.status)+(d.error&&/failed|refused/.test(d.status)?d.error:"")+(d.status==="sent"?" at "+time(d.sentAt)+".":""));
  $("b").hidden=d.status!=="pending";
}
async function load(){
  const r=await fetch(api+"?k="+k,{cache:"no-store"});
  if(!r.ok)throw Error(r.status===404?"This draft is gone, or the link is wrong.":"The watcher answered "+r.status+".");
  return r.json();
}
async function decide(what){
  $("b").hidden=true;say(what==="approve"?"Sending…":"Skipping…");
  try{
    const r=await fetch(api+"/"+what,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({key:k,by:"approve page"}),cache:"no-store"});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(j.error||"status "+r.status);
    let d=j.draft;show(d);
    for(let i=0;i<20&&d.status==="approved";i++){await new Promise(f=>setTimeout(f,2000));d=await load();show(d)}
  }catch(e){say("That didn't work: "+(e.message||e)+".")}
}
$("a").onclick=()=>decide("approve");$("r").onclick=()=>decide("reject");
if(!/^[A-Za-z0-9_-]{8}$/.test(id)||!/^[0-9a-f]{32}$/.test(k))say("This link has no draft in it.");
else load().then(d=>{show(d);if(q.get("do")==="reject"){$("a").className="";$("r").className="hi"}}).catch(e=>say(e.message));`;

const hash = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

export const APPROVE_CSP = `default-src 'none'; script-src ${hash(SCRIPT)}; style-src ${hash(STYLE)}; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export const APPROVE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>WhatsApp draft</title>
<style>${STYLE}</style></head>
<body><h1 id="h">WhatsApp draft</h1><p id="m"></p><pre id="t" hidden></pre><p id="s">Loading…</p><div id="b" hidden><button id="a" class="hi">Send</button><button id="r">Skip</button></div>
<script>${SCRIPT}</script></body></html>`;

export const APPROVE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": APPROVE_CSP,
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};
