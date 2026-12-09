/* ===== Vesica workspace core =====
   Runs in two modes:
   - local: everything in this browser (localStorage). Used by the standalone single-file build.
   - server: platform.js sets P.on and takes over storage, accounts, ingestion, AI, discussion and sharing.
   platform.js extends this file through the P object; this file never calls the network itself. */
const P = window.P = window.P || {on:false};
const LS = 'vesica.v1';
const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = p => (p||'id') + '_' + Math.random().toString(36).slice(2, 9);
const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const TYPE_META = {
  person:{label:'Person', color:'#b9a2e8', shape:'ellipse'},
  org:{label:'Organization', color:'#45b9a8', shape:'hexagon'},
  location:{label:'Place', color:'#d9b46a', shape:'diamond'},
  address:{label:'Address', color:'#c99a52', shape:'round-diamond'},
  domain:{label:'Domain', color:'#7fb4e0', shape:'triangle'},
  email:{label:'Email', color:'#7fb4e0', shape:'round-triangle'},
  custom:{label:'Custom rule', color:'#de7b6c', shape:'octagon'},
  date:{label:'Date', color:'#a9b8b6'}, money:{label:'Amount', color:'#7cc28e'}
};
const EDGE_STATUS = ['source claim','verified','disputed','rejected','hypothesis','AI interpretation'];
const ENT_STATUS = ['extracted','verified','disputed','rejected'];
const STATUS_CHIP = {'verified':'ok','source claim':'','extracted':'','disputed':'bad','rejected':'bad','hypothesis':'warn','co-mention':'','AI interpretation':'vio'};
const EXPLAIN = {
  'registered address':['The company moved between the dates of the two sources','One source is out of date','The addresses are different sites, such as a registered office and an operating yard','One address belongs to a registered agent or nominee service','A data-entry error in one source'],
  default:['The sources describe different events or record types','Day/month order or format confusion','A data-entry error in one source','The sources draw on different jurisdictions or registries']
};

let store = {cases:[], activeId:null};
let ui = {tab:'evidence', q:'', showArchived:false, sel:null, gTypes:new Set(GRAPH_TYPES), showCo:false, layout:'radial', listView:false, path:null, addOpen:false, confirm:null, tl:{event:true, published:true, collected:true}, pos:{}, animated:{}, rail:false};
let ver = 0, cache = {id:null, ver:-1, a:null}, cy = null;

/* ---------- persistence ---------- */
let saveT;
function save(){
  if(P.isTransient && P.isTransient()) return;
  if(P.on) return P.save();
  clearTimeout(saveT);
  saveT = setTimeout(()=>{
    const el = $('#savestate');
    try{ localStorage.setItem(LS, JSON.stringify(store)); if(el){ el.textContent='Saved in this browser'; el.classList.remove('err'); } }
    catch(e){ if(el){ el.textContent='Not saved: browser storage is unavailable'; el.classList.add('err'); } }
  }, 250);
}
function load(){ try{ const raw = localStorage.getItem(LS); if(raw){ const s = JSON.parse(raw); if(s && Array.isArray(s.cases)) return s; } }catch(e){} return null; }

async function sha256(text){
  try{ const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join(''); }
  catch(e){ return 'unavailable'; }
}

function blankCase(f={}){
  const now = new Date().toISOString();
  return Object.assign({id:uid('case'), title:'Untitled investigation', description:'', questions:[], tags:[], status:'active', archived:false, demo:false, created:now, updated:now,
    evidence:[], rules:[], entityStatus:{}, edgeStatus:{}, manualEdges:[], dateOverrides:{}, contraState:{}, tasks:[], log:[], dismissed:[], aiRuns:{},
    reasoning:{mode:'deductive', deductive:{premises:'', goal:''}, inductive:{evId:null, col:'', val:'', split:'', random:false, population:''}, abductive:{problems:[], active:null}}}, f);
}
async function buildDemo(){
  const c = blankCase({title:'Port Calder dredging contract', description:'Fictional training case. A harbor committee awarded a dredging contract to a recently incorporated company. Public filings suggest links between the company, a consultancy it paid, and the committee chair.',
    questions:['Who controls Meridian Freight Holdings Ltd?','Is there an undisclosed link between the committee chair and the contractor?','Which registered address for Meridian is current?'],
    tags:['procurement','conflict of interest','fictional'], demo:true});
  const t0 = Date.now() - 3*864e5;
  for(const [i,d] of DEMO_EVIDENCE.entries()){
    const content = d.content || demoCSV();
    c.evidence.push({id:uid('ev'), code:'E'+(i+1), title:d.title, kind:d.kind, source:d.source, published:d.published, collected:new Date(t0 + i*5*36e5).toISOString(), content, hash:await sha256(content), size:content.length});
  }
  c.reasoning.deductive = {premises:DEMO_PREMISES, goal:'Meridian Freight Holdings Ltd is subject to registrar audit'};
  c.reasoning.inductive = {evId:c.evidence[3].id, col:'annual_return_filed', val:'yes', split:'incorporated_year', random:false, population:'All harbor contractors registered in Registry A'};
  const H = ['Relocation between the two dates','One record is out of date','Two different sites (registered office vs yard)','Data-entry error in one source','Registered-agent or nominee address'];
  const tests = ['Registry filing history: is there a change-of-address filing between January and March 2024?','Request a current certificate from the registry and compare issue dates of both sources','Check whether 18 Quay Street is an operating yard: site records, imagery, port lease register','Check the address printed on the signed contract in the council file','Search the registry for other companies registered at 4 Lantern Row, Hollis Bay'];
  const hyps = H.map((n,i)=>({id:'h'+(i+1), name:n, test:tests[i]}));
  const evs = [
    {id:'x1', text:'Council minutes list 18 Quay Street, Port Calder', ref:'E1'},
    {id:'x2', text:'Registry extract lists 4 Lantern Row, Hollis Bay', ref:'E2'},
    {id:'x3', text:'Incorporated 9 Jan 2024; contract awarded 14 Mar 2024, nine weeks later', ref:'E2'},
    {id:'x4', text:'Shareholder Kestrel Advisory LLC was incorporated in Hollis Bay', ref:'E3'}
  ];
  const R = {x1:'CCCCC', x2:'CCCCC', x3:'INCNC', x4:'NNNNC'};
  const ratings = {};
  evs.forEach(e=>hyps.forEach((h,i)=>ratings[h.id+'|'+e.id] = R[e.id][i]));
  const pid = uid('p');
  c.reasoning.abductive = {active:pid, problems:[{id:pid, title:'Two registered addresses for Meridian Freight Holdings Ltd', observation:'The council minutes (E1) and the registry extract (E2) give different registered addresses for the same company.', contra:'org:meridian freight holdings ltd|registered address', hypotheses:hyps, evidence:evs, ratings}]};
  c.tasks = [
    {id:uid('t'), text:'Request the filing history for Meridian Freight Holdings Ltd', done:false, created:new Date(t0+864e5).toISOString()},
    {id:uid('t'), text:'Check whether the committee minutes record a declaration of interest', done:false, created:new Date(t0+864e5).toISOString()}
  ];
  c.log = [{t:new Date(t0).toISOString(), msg:'Case opened from the demo template'}];
  return c;
}

function cur(){ if(P.view && P.view()) return P.view(); return store.cases.find(c=>c.id===store.activeId) || store.cases.find(c=>!c.archived) || store.cases[0]; }
function A(){ const c = cur(); if(cache.id!==c.id || cache.ver!==ver) cache = {id:c.id, ver, a:analyze(c)}; return cache.a; }
function touch(c, msg){ c.updated = new Date().toISOString(); if(msg) c.log.unshift({t:c.updated, msg}); ver++; save(); }
function entStatus(c,k){ return c.entityStatus[k] || 'extracted'; }
function edgeStatus(c,ed){ return c.edgeStatus[ed.key] || (ed.kind==='manual'?'hypothesis':ed.kind==='comention'?'co-mention':ed.kind==='ai'?'AI interpretation':'source claim'); }
function evById(c,id){ return c.evidence.find(e=>e.id===id); }
function evCode(c,id){ const e = evById(c,id); return e ? e.code : '?'; }
function nameOf(a,k){ const e = a.entities.get(k); return e ? e.name : k; }
function fmtDate(iso){ if(!iso) return '—'; const d = new Date(iso); if(isNaN(d)) return iso; return d.toISOString().slice(0,10); }
function fmtTime(iso){ const d = new Date(iso); return isNaN(d) ? '' : d.toISOString().slice(0,16).replace('T',' '); }
function chip(st){ return `<span class="chip ${STATUS_CHIP[st]||''}">${esc(st)}</span>`; }
function toast(msg){ const t = document.createElement('div'); t.className='toast'; t.textContent=msg; document.body.appendChild(t); setTimeout(()=>t.remove(), 2200); }
async function copyText(text, btn){
  try{ await navigator.clipboard.writeText(text); toast('Copied'); }
  catch(e){ const ta = btn && btn.closest('.modal,.sect,.panel') ? btn.closest('.modal,.sect,.panel').querySelector('textarea') : null; if(ta){ ta.focus(); ta.select(); toast('Press Ctrl+C or ⌘C to copy the selected text'); } else toast('Copy is blocked here. Select the text and copy it manually.'); }
}

/* ---------- highlighting ---------- */
function hlSentence(obj, onlyRange){
  const s = obj.text; let out = '', pos = 0;
  obj.spans.forEach(sp=>{
    if(onlyRange && (sp.end<=onlyRange[0] || sp.start>=onlyRange[1])) return;
    if(sp.start<pos) return;
    out += esc(s.slice(pos, sp.start)) + `<mark class="t-${sp.type}" data-act="sel-ent" data-k="${esc(sp.key)}" title="${esc(TYPE_META[sp.type]?.label||sp.type)}">${esc(s.slice(sp.start, sp.end))}</mark>`;
    pos = sp.end;
  });
  return out + esc(s.slice(pos));
}
function passage(c, a, m){
  const ev = evById(c, m.ev); const sobj = (a.evSents[m.ev]||[])[m.si];
  const body = m.ai ? `${esc(m.sentence.slice(0,m.s))}<mark class="mark-ai" title="AI-suggested">${esc(m.sentence.slice(m.s,m.e))}</mark>${esc(m.sentence.slice(m.e))}` : (sobj ? hlSentence(sobj, [m.s, m.e]) : esc(m.sentence));
  return `<div class="passage"><span class="src">${esc(ev?ev.code:'?')} · ${esc(ev?ev.title:'')}${ev&&ev.published?' · published '+esc(ev.published):''}</span>${body}</div>`;
}

/* ---------- render ---------- */
function render(){ if(P.render && P.render()) return; renderRail(); renderMain(); }
function renderRail(){
  const rail = $('#rail'); rail.classList.toggle('open', ui.rail);
  const q = ui.q.toLowerCase();
  const list = store.cases.filter(c=>(ui.showArchived ? true : !c.archived) && (!q || (c.title+' '+c.tags.join(' ')+' '+c.description).toLowerCase().includes(q)))
    .sort((a,b)=>b.updated.localeCompare(a.updated));
  rail.innerHTML = `
    <div class="row" style="justify-content:space-between"><span class="eyebrow">Investigations</span><button class="btn sm" data-act="new-case">New</button></div>
    <input type="search" class="search" id="caseq" placeholder="Search cases and tags" value="${esc(ui.q)}" aria-label="Search cases">
    <div class="caselist">${list.map(c=>`
      <button class="caseitem ${c.id===cur().id?'on':''}" data-act="open-case" data-id="${c.id}">
        <i class="dot ${esc(c.status)}"></i>
        <span><span class="t">${esc(c.title)}${c.archived?' <span class="faint">(archived)</span>':''}</span>
        <span class="m">${c.evidence.length} sources · ${fmtDate(c.updated)}</span></span>
      </button>`).join('') || '<p class="muted" style="font-size:13px">No cases match.</p>'}</div>
    <label class="row" style="font-size:12.5px;color:var(--muted)"><input type="checkbox" id="showarch" ${ui.showArchived?'checked':''}> Show archived</label>
    <div class="railfoot">
      <button class="btn sm" data-act="import">Import case (JSON)</button>
      <button class="btn sm ghost" data-act="restore-demo">Add the demo case again</button>
      <p class="faint" style="font-size:11.5px">${P.on?'Cases are stored on this Vesica server.':'Cases live in this browser only. Export them to keep a copy.'}</p>
    </div>`;
}

function renderMain(){
  const c = cur(), a = A();
  const contraOpen = a.contradictions.filter(x=>!(c.contraState[x.key]&&c.contraState[x.key].status&&c.contraState[x.key].status!=='open')).length;
  const tabs = [['evidence','Evidence',c.evidence.length],['graph','Graph',[...a.entities.values()].filter(e=>GRAPH_TYPES.includes(e.type)).length],['timeline','Timeline',a.dates.length],['contradictions','Contradictions',a.contradictions.length, contraOpen>0],['reasoning','Reasoning',''],['tasks','Tasks',c.tasks.filter(t=>!t.done).length],['report','Report','']];
  $('#main').innerHTML = `
    <section class="casehead">
      ${P.banner?P.banner(c):''}
      ${c.demo?'<p class="fictional">Fictional demo case. Every person, company, address and document here is invented for training.</p>':''}
      <input class="titlein" id="f-title" value="${esc(c.title)}" aria-label="Case title">
      <div class="meta">
        <select id="f-status" aria-label="Case status">${['open','active','paused','closed'].map(s=>`<option ${c.status===s?'selected':''}>${s}</option>`).join('')}</select>
        ${c.tags.map(t=>`<span class="chip">${esc(t)}</span>`).join('')}
        <span class="faint mono">updated ${fmtTime(c.updated)}</span>
        <span class="spacer" style="flex:1"></span>
        ${P.caseActions ? P.caseActions(c) : ''}
        <button class="btn sm" data-act="export">Export</button>
        ${P.isTransient && P.isTransient() ? '' : `<button class="btn sm" data-act="dup-case">Duplicate</button>
        <button class="btn sm" data-act="arch-case">${c.archived?'Unarchive':'Archive'}</button>
        ${ui.confirm==='del-case'?`<span class="confirm">Delete this case${P.on?' for everyone with access':''}? <button class="btn sm danger" data-act="del-case-yes">Delete</button><button class="btn sm" data-act="confirm-no">Keep</button></span>`:`<button class="btn sm ghost danger" data-act="del-case">Delete</button>`}`}
      </div>
      <details class="more"><summary>Case brief and research questions</summary>
        <div class="grid2" style="margin-top:13px">
          <label class="f"><span>Description</span><textarea id="f-desc" rows="4">${esc(c.description)}</textarea></label>
          <label class="f"><span>Research questions, one per line</span><textarea id="f-q" rows="4">${esc(c.questions.join('\n'))}</textarea></label>
          <label class="f"><span>Tags, comma separated</span><input type="text" id="f-tags" value="${esc(c.tags.join(', '))}"></label>
        </div>
      </details>
    </section>
    <nav class="tabs" role="tablist">${tabs.map(([k,l,n,alert])=>`<button class="tab ${ui.tab===k?'on':''}" role="tab" aria-selected="${ui.tab===k}" data-act="tab" data-tab="${k}">${l}${n!==''?` <span class="n ${alert?'alert':''}">${n}</span>`:''}</button>`).join('')}</nav>
    <div id="view"></div>`;
  renderView();
}

function renderView(){
  const v = $('#view'); if(!v) return;
  if(cy && ui.tab!=='graph'){ stashPos(); cy.destroy(); cy = null; }
  const fn = {evidence:viewEvidence, graph:viewGraph, timeline:viewTimeline, contradictions:viewContra, reasoning:viewReasoning, tasks:viewTasks, report:viewReport}[ui.tab];
  v.innerHTML = fn(cur(), A());
  if(ui.tab==='graph') mountGraph();
  if(ui.tab==='reasoning') renderReasonOut();
}

/* ---------- Evidence ---------- */
function viewEvidence(c, a){
  const counts = id => { const s = a.evSents[id]||[]; const keys = new Set(); s.forEach(x=>x.spans.forEach(sp=>keys.add(sp.key))); return keys.size; };
  return `
  <div class="sect">
    <div class="head"><h2>Evidence</h2>${P.isTransient && P.isTransient() ? '' : `<button class="btn ${ui.addOpen?'':'primary'}" data-act="toggle-add">${ui.addOpen?'Close':'Add evidence'}</button>`}</div>
    ${ui.addOpen?((P.ingestForm?P.ingestForm(c):'')+addForm()):''}
    <div class="evlist">${c.evidence.map(e=>{
      const t = isStructured(e) ? tableOf(e) : null;
      return `<details class="ev" ${ui.openEv===e.id?'open':''} data-ev="${e.id}">
        <summary><span class="code">${esc(e.code)}</span>
          <span style="min-width:0"><span class="tt">${esc(e.title)}</span><br><span class="sub">${esc(e.source||'no source recorded')}</span></span>
          <span class="chip">${isStructured(e)?`${t.rows.length} rows`:`${counts(e.id)} entities`}</span></summary>
        <div class="body">
          <dl class="prov">
            <dt>Kind</dt><dd>${esc(e.kind)}${isStructured(e)?' · structured, used by inductive reasoning':''}</dd>
            <dt>Source</dt><dd>${esc(e.source||'—')}</dd>
            <dt>Collected</dt><dd class="mono">${fmtTime(e.collected)} UTC</dd>
            <dt>Published</dt><dd><input type="date" value="${esc(e.published||'')}" data-evpub="${e.id}" aria-label="Publication date"></dd>
            <dt>SHA-256${e.originalHash?' (text)':''}</dt><dd class="hash">${esc(e.hash)}</dd>
            ${e.originalHash?`<dt>SHA-256 (original)</dt><dd class="hash">${esc(e.originalHash)}</dd>`:''}
            <dt>Size</dt><dd class="mono">${e.size.toLocaleString()} characters${e.originalSize?` · original ${e.originalSize.toLocaleString()} bytes, ${esc(e.mime||'')}`:''}</dd>
            ${c.aiRuns&&c.aiRuns[e.id]?`<dt>AI pass</dt><dd>${esc(c.aiRuns[e.id].model||'')} · ${c.aiRuns[e.id].entities.length} entities, ${c.aiRuns[e.id].relations.length} relations kept · ${fmtTime(c.aiRuns[e.id].at)}</dd>`:''}
          </dl>
          ${(e.warnings||[]).map(w=>`<p class="chip warn" style="white-space:normal;border-radius:5px;padding:5px 9px">${esc(w)}</p>`).join('')}
          ${e.meta&&Object.keys(e.meta).length?`<details class="more"><summary>Source metadata</summary><div class="tbl-wrap" style="margin-top:8px"><table class="metatbl">${Object.entries(e.meta).map(([k,v])=>`<tr><td>${esc(k)}</td><td class="mono" style="word-break:break-all">${esc(typeof v==='object'?JSON.stringify(v):v)}</td></tr>`).join('')}</table></div></details>`:''}
          ${P.evExtras?P.evExtras(c,e):''}
          ${isStructured(e) ? structuredPreview(t) : `<div class="text">${(a.evSents[e.id]||[]).map(s=>hlSentence(s)).join(' ')}</div>`}
          <div class="row">${ui.confirm==='del-ev:'+e.id?`<span class="confirm">Remove ${esc(e.code)} and everything extracted from it? <button class="btn sm danger" data-act="del-ev-yes" data-id="${e.id}">Remove</button><button class="btn sm" data-act="confirm-no">Keep</button></span>`:`<button class="btn sm ghost danger" data-act="del-ev" data-id="${e.id}">Remove source</button>`}</div>
        </div></details>`;}).join('') || '<div class="empty">No evidence yet. Add a document, pasted text or a data file to start extracting.</div>'}</div>
  </div>
  <div class="sect">
    <div class="head"><h3>Extraction rules</h3><span class="muted" style="font-size:12.5px">Built-in rules find organizations, people, places, addresses, dates, amounts, domains and emails. Add your own patterns below.</span></div>
    ${c.rules.length?`<div class="tbl-wrap"><table><tr><th>Label</th><th>Pattern</th><th></th></tr>${c.rules.map(r=>`<tr><td>${esc(r.name)}</td><td class="mono">${esc(r.pattern)}</td><td><button class="btn sm ghost danger" data-act="del-rule" data-id="${r.id}">Remove</button></td></tr>`).join('')}</table></div>`:''}
    <div class="row">
      <input type="text" id="rule-name" placeholder="Label, e.g. Company number" style="flex:1 1 160px">
      <input type="text" id="rule-pat" class="mono" placeholder="Regex, e.g. MFH-\\d{4}-\\d{4}" style="flex:2 1 220px">
      <button class="btn" data-act="add-rule">Add rule</button>
    </div>
    <p class="faint" id="rule-err" style="font-size:12.5px"></p>
  </div>`;
}
function structuredPreview(t){
  if(t.error) return `<p class="muted">${esc(t.error)}</p>`;
  const rows = t.rows.slice(0,8);
  return `<div class="tbl-wrap"><table><tr>${t.cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr>${rows.map(r=>`<tr>${t.cols.map(c=>`<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</table></div><p class="faint" style="font-size:12px">Showing ${rows.length} of ${t.rows.length} rows.</p>`;
}
function addForm(){
  return `<div class="panel addform">
    ${P.on?'<p class="eyebrow">Or paste text directly</p>':''}
    <div class="grid2">
      <label class="f"><span>Title</span><input type="text" id="ev-title" placeholder="e.g. Registry extract for Acme Ltd"></label>
      <label class="f"><span>Kind</span><select id="ev-kind"><option value="text">Text or document</option><option value="url">Web page (paste its text)</option><option value="note">Analyst note</option><option value="csv">CSV data</option><option value="json">JSON data</option></select></label>
      <label class="f"><span>Source URL or filename</span><input type="text" id="ev-src" placeholder="https://… or file name"></label>
      <label class="f"><span>Publication date (if known)</span><input type="date" id="ev-pub"></label>
    </div>
    <label class="f"><span>Content</span><textarea id="ev-content" rows="7" placeholder="Paste the text, CSV or JSON here."></textarea></label>
    <div class="row">
      <label class="btn sm" style="cursor:pointer">Load a file<input type="file" id="ev-file" accept=".txt,.md,.csv,.json,.html,.htm,.pdf" hidden></label>
      <span class="faint" style="font-size:12px" id="ev-filemsg">Text, Markdown, HTML, CSV and JSON files are read in your browser. Nothing is uploaded.</span>
    </div>
    ${P.on?'':`<p class="faint" style="font-size:12px">This page can't fetch websites on its own. For a web page, paste its text and keep the URL as the source. The SHA-256 hash is computed on exactly the content you save.</p>`}
    <div class="row"><button class="btn primary" data-act="save-ev">Save and extract</button><span id="ev-err" style="color:var(--bad);font-size:12.5px"></span></div>
  </div>`;
}

/* ---------- Graph ---------- */
function viewGraph(c, a){
  const types = GRAPH_TYPES.filter(t=>[...a.entities.values()].some(e=>e.type===t));
  return `
  <div class="gtools">
    ${types.map(t=>`<button class="typechip ${ui.gTypes.has(t)?'':'off'}" style="--c:${TYPE_META[t].color}" data-act="gtype" data-t="${t}" aria-pressed="${ui.gTypes.has(t)}"><i></i>${TYPE_META[t].label}</button>`).join('')}
    <span style="flex:1"></span>
    <input type="search" id="gq" placeholder="Find in graph" aria-label="Find in graph" style="width:150px">
    <select id="glayout" aria-label="Layout"><option value="radial" ${ui.layout==='radial'?'selected':''}>Radial</option><option value="force" ${ui.layout==='force'?'selected':''}>Force</option><option value="ring" ${ui.layout==='ring'?'selected':''}>Ring</option></select>
    <label class="row" style="font-size:12.5px;color:var(--muted)"><input type="checkbox" id="gco" ${ui.showCo?'checked':''}> Co-mentions</label>
    <button class="btn sm" data-act="gfit">Fit</button>
    ${P.on?'<button class="btn sm" data-act="gpng">PNG</button>':''}
    <button class="btn sm" data-act="glist">${ui.listView?'Graph view':'List view'}</button>
  </div>
  ${ui.listView ? listView(c,a) : `
  <div class="gwrap">
    <div><div id="cy" role="img" aria-label="Relationship graph. Use List view for an accessible table."></div>
      <div class="legend">
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#a9b8b6" stroke-width="1.6"/></svg>Documented in a source</span>
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#7cc28e" stroke-width="2.4"/></svg>Verified</span>
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#d6a85a" stroke-width="1.6" stroke-dasharray="2 3"/></svg>Analyst hypothesis</span>
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#de7b6c" stroke-width="1.6" stroke-dasharray="6 3"/></svg>Disputed</span>
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#a597d8" stroke-width="1.6" stroke-dasharray="6 3"/></svg>AI interpretation</span>
        <span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#5d6d6b" stroke-width="1" stroke-dasharray="4 4"/></svg>Co-mention (not a relationship)</span>
      </div>
    </div>
    <aside class="panel inspector" id="insp">${inspector(c,a)}</aside>
  </div>`}`;
}
function listView(c,a){
  const ents = [...a.entities.values()].filter(e=>ui.gTypes.has(e.type)||!GRAPH_TYPES.includes(e.type));
  const deg = k => [...a.edges.values()].filter(e=>e.kind!=='comention'&&(e.from===k||e.to===k)).length;
  return `<div class="sect"><h3>Entities</h3><div class="tbl-wrap"><table><tr><th>Name</th><th>Type</th><th>Status</th><th>Sources</th><th class="num">Links</th></tr>
    ${ents.map(e=>`<tr><td><button class="btn ghost sm" data-act="sel-ent" data-k="${esc(e.key)}" style="padding:0">${esc(e.name)}</button></td><td>${esc(TYPE_META[e.type]?.label||e.type)}</td><td>${chip(entStatus(c,e.key))}</td><td class="mono">${[...new Set(e.mentions.map(m=>evCode(c,m.ev)))].join(' ')}</td><td class="num">${deg(e.key)}</td></tr>`).join('')}</table></div></div>
  <div class="sect"><h3>Relationships</h3><div class="tbl-wrap"><table><tr><th>From</th><th>Relationship</th><th>To</th><th>Status</th><th>Sources</th></tr>
    ${[...a.edges.values()].filter(e=>e.kind!=='comention'||ui.showCo).map(e=>`<tr><td>${esc(nameOf(a,e.from))}</td><td class="mono">${esc(e.label)}</td><td>${esc(nameOf(a,e.to))}</td><td>${chip(edgeStatus(c,e))}</td><td class="mono">${[...new Set(e.mentions.map(m=>evCode(c,m.ev)))].join(' ')||'analyst'}</td></tr>`).join('')}</table></div></div>`;
}
function inspector(c, a){
  const sel = ui.sel;
  if(ui.path){
    const p = ui.path;
    if(!p.nodes) return `<p class="eyebrow">Path</p><p>No documented path between <b>${esc(nameOf(a,p.from))}</b> and <b>${esc(nameOf(a,p.to))}</b> using the relationships currently shown.</p><button class="btn sm" data-act="clear-path">Clear</button>`;
    return `<div class="sect" style="gap:13px"><p class="eyebrow">Path · ${p.edges.length} step${p.edges.length===1?'':'s'}</p>
      <h3>${esc(nameOf(a,p.from))} → ${esc(nameOf(a,p.to))}</h3>
      ${p.edges.map((ek,i)=>{ const ed = a.edges.get(ek); const fwd = ed.from===p.nodes[i]; return `<div class="step"><span class="n">${i+1}</span><div><div>${esc(nameOf(a,p.nodes[i]))} <span class="rel">${fwd?'—'+esc(ed.label)+'→':'←'+esc(ed.label)+'—'}</span> ${esc(nameOf(a,p.nodes[i+1]))} ${chip(edgeStatus(c,ed))}</div>${ed.mentions.slice(0,1).map(m=>passage(c,a,m)).join('')}</div></div>`; }).join('')}
      <p class="faint" style="font-size:12.5px">A chain of documented links is a lead. It shows what to examine, not what happened.</p>
      <div class="row"><button class="btn sm" data-act="path-task">Add as task</button><button class="btn sm ghost" data-act="clear-path">Clear path</button></div></div>`;
  }
  if(!sel){
    const nE = [...a.entities.values()].filter(e=>GRAPH_TYPES.includes(e.type)).length;
    const claims = [...a.edges.values()].filter(e=>e.kind==='claim').length;
    const ver = [...a.edges.values()].filter(e=>edgeStatus(c,e)==='verified').length;
    return `<div class="sect" style="gap:13px"><p class="eyebrow">Case network</p>
      <p><span class="big tnum">${nE}</span> <span class="muted">entities</span></p>
      <dl class="prov"><dt>Documented links</dt><dd class="tnum">${claims}</dd><dt>Verified by you</dt><dd class="tnum">${ver}</dd><dt>Hypotheses</dt><dd class="tnum">${c.manualEdges.length}</dd><dt>Open contradictions</dt><dd class="tnum">${a.contradictions.length}</dd></dl>
      <p class="muted" style="font-size:13px">Select a node or a line to see the passages behind it. Lines appear only where a source states a relationship. Two names in the same sentence are not treated as connected unless you turn on co-mentions.</p></div>`;
  }
  if(sel.type==='node'){
    const en = a.entities.get(sel.key); if(!en) return '';
    const st = entStatus(c, en.key);
    const links = [...a.edges.values()].filter(e=>(e.from===en.key||e.to===en.key)&&(e.kind!=='comention'||ui.showCo));
    const others = [...a.entities.values()].filter(e=>e.key!==en.key && GRAPH_TYPES.includes(e.type));
    const srcs = [...new Set(en.mentions.map(m=>evCode(c,m.ev)))];
    return `<div class="sect" style="gap:13px">
      <div class="kv"><span class="eyebrow">${esc(TYPE_META[en.type]?.label||en.type)}</span>
        <select data-entst="${esc(en.key)}" aria-label="Entity status">${ENT_STATUS.map(s=>`<option ${s===st?'selected':''}>${s}</option>`).join('')}</select></div>
      <h3 style="font-size:21px">${esc(en.name)}</h3>
      <div class="row">${srcs.map(s=>`<span class="code">${s}</span>`).join('')}<span class="faint" style="font-size:12px">${en.mentions.length} mention${en.mentions.length===1?'':'s'} in ${srcs.length} source${srcs.length===1?'':'s'}</span></div>
      <div><p class="eyebrow" style="margin-bottom:5px">Connections</p><div class="linklist">${links.map(ed=>{ const out = ed.from===en.key; const other = out?ed.to:ed.from; return `<div class="linkrow"><div><span class="rel">${out?'—'+esc(ed.label)+'→':'←'+esc(ed.label)+'—'}</span> <button data-act="sel-ent" data-k="${esc(other)}">${esc(nameOf(a,other))}</button></div><button class="chip ${STATUS_CHIP[edgeStatus(c,ed)]||''}" data-act="sel-edge" data-k="${esc(ed.key)}" style="cursor:pointer">${esc(edgeStatus(c,ed))}</button></div>`; }).join('') || '<p class="muted" style="font-size:13px">No documented connections.</p>'}</div></div>
      <div><p class="eyebrow" style="margin-bottom:5px">Where it appears</p><div class="sect" style="gap:8px">${en.mentions.slice(0,6).map(m=>passage(c,a,m)).join('')}</div></div>
      <div class="sect" style="gap:8px"><p class="eyebrow">Trace a path</p>
        <div class="row"><select id="path-to" style="flex:1 1 140px" aria-label="Path target">${others.map(o=>`<option value="${esc(o.key)}">${esc(o.name)}</option>`).join('')}</select><button class="btn sm" data-act="find-path" data-k="${esc(en.key)}">Trace</button></div></div>
      <div class="sect" style="gap:8px"><p class="eyebrow">Propose a link (hypothesis)</p>
        <div class="row"><input type="text" id="hyp-label" placeholder="e.g. may control" style="flex:1 1 100px"><select id="hyp-to" style="flex:1 1 120px" aria-label="Link target">${others.map(o=>`<option value="${esc(o.key)}">${esc(o.name)}</option>`).join('')}</select><button class="btn sm" data-act="add-hyp" data-k="${esc(en.key)}">Add</button></div>
        <p class="faint" style="font-size:12px">Hypotheses show as dotted amber lines and stay labeled as unverified in reports.</p></div>
      <button class="btn sm" data-act="ent-task" data-k="${esc(en.key)}">Add task: corroborate ${esc(en.name)}</button>
      ${en.aiOnly?'<p class="chip vio" style="white-space:normal;border-radius:5px;padding:5px 9px">Suggested by an AI pass only. Rule-based extraction did not find it. Check the passage before relying on it.</p>':''}
      ${P.inspExtras?P.inspExtras(c,a,{type:'node',en}):''}
    </div>`;
  }
  if(sel.type==='edge'){
    const ed = a.edges.get(sel.key); if(!ed) return '';
    const st = edgeStatus(c, ed);
    const opts = ed.kind==='comention' ? ['co-mention'] : EDGE_STATUS;
    return `<div class="sect" style="gap:13px">
      <div class="kv"><span class="eyebrow">${ed.kind==='manual'?'Analyst hypothesis':ed.kind==='comention'?'Co-mention':ed.kind==='ai'?'AI-suggested relationship':'Documented relationship'}</span>
        ${ed.kind==='comention'?chip('co-mention'):`<select data-edgest="${esc(ed.key)}" aria-label="Relationship status">${opts.map(s=>`<option ${s===st?'selected':''}>${s}</option>`).join('')}</select>`}</div>
      <h3><button class="btn ghost" style="padding:0;font:inherit" data-act="sel-ent" data-k="${esc(ed.from)}">${esc(nameOf(a,ed.from))}</button> <span class="rel">—${esc(ed.label)}→</span> <button class="btn ghost" style="padding:0;font:inherit" data-act="sel-ent" data-k="${esc(ed.to)}">${esc(nameOf(a,ed.to))}</button></h3>
      ${ed.kind==='comention'?'<p class="muted" style="font-size:13px">These appear in the same sentence. That alone does not show a relationship.</p>':''}
      ${ed.mentions.length?`<div class="sect" style="gap:8px">${ed.mentions.map(m=>passage(c,a,m)).join('')}</div>`:`<p class="muted" style="font-size:13px">${ed.note?esc(ed.note):'Added by an analyst. No source passage yet.'}</p>`}
      ${ed.kind==='manual'?`<button class="btn sm ghost danger" data-act="del-hyp" data-id="${esc(ed.key)}">Remove hypothesis</button>`:''}
      ${ed.kind==='ai'?'<p class="muted" style="font-size:13px">An AI model reported this relationship and quoted the passage above, which was checked to exist verbatim in the source. Whether the passage supports the relationship is for you to judge.</p>':''}
      ${P.inspExtras?P.inspExtras(c,a,{type:'edge',ed}):''}
    </div>`;
  }
  return '';
}
function stashPos(){ if(!cy) return; const m = ui.pos[cur().id] = ui.pos[cur().id] || {}; cy.nodes().forEach(n=>{ m[n.id()] = {...n.position()}; }); }
function cyStyle(){
  return [
    {selector:'node', style:{'background-color':'data(color)','background-opacity':.2,'border-width':1.5,'border-color':'data(color)','shape':'data(shape)','width':'data(size)','height':'data(size)','label':'data(label)','color':'#e4ebe9','font-family':'IBM Plex Sans, system-ui, sans-serif','font-size':10,'text-valign':'bottom','text-margin-y':6,'text-wrap':'wrap','text-max-width':118,'text-background-color':'#070a0b','text-background-opacity':.7,'text-background-padding':2,'transition-property':'opacity, border-width','transition-duration':'200ms'}},
    {selector:'node[st = "verified"]', style:{'border-width':3,'border-color':'#7cc28e','background-opacity':.32}},
    {selector:'node[st = "disputed"]', style:{'border-style':'dashed','border-color':'#de7b6c'}},
    {selector:'node[st = "rejected"]', style:{'opacity':.3}},
    {selector:'node:selected', style:{'border-width':3,'border-color':'#45b9a8','background-opacity':.5,'underlay-color':'#45b9a8','underlay-opacity':.12,'underlay-padding':8}},
    {selector:'edge', style:{'width':1.6,'line-color':'#7d8d8b','target-arrow-color':'#7d8d8b','target-arrow-shape':'triangle','arrow-scale':.75,'curve-style':'bezier','label':'data(label)','font-family':'IBM Plex Mono, monospace','font-size':8,'color':'#a9b8b6','text-rotation':'autorotate','text-background-color':'#070a0b','text-background-opacity':.85,'text-background-padding':2}},
    {selector:'edge[st = "verified"]', style:{'width':2.6,'line-color':'#7cc28e','target-arrow-color':'#7cc28e'}},
    {selector:'edge[st = "hypothesis"]', style:{'line-style':'dotted','line-color':'#d6a85a','target-arrow-color':'#d6a85a','color':'#d6a85a'}},
    {selector:'edge[st = "disputed"]', style:{'line-style':'dashed','line-color':'#de7b6c','target-arrow-color':'#de7b6c'}},
    {selector:'edge[st = "rejected"]', style:{'opacity':.2}},
    {selector:'edge[kind = "comention"]', style:{'line-style':'dashed','line-dash-pattern':[4,4],'width':1,'line-color':'#3d4d4b','target-arrow-shape':'none','label':''}},
    {selector:'edge[kind = "ai"][st = "AI interpretation"]', style:{'line-style':'dashed','line-dash-pattern':[6,3],'line-color':'#a597d8','target-arrow-color':'#a597d8','color':'#a597d8'}},
    {selector:'node[?aiOnly][st = "extracted"]', style:{'border-style':'dashed','border-color':'#a597d8'}},
    {selector:'edge:selected', style:{'width':3,'line-color':'#45b9a8','target-arrow-color':'#45b9a8'}},
    {selector:'.dim', style:{'opacity':.12}},
    {selector:'.hl', style:{'opacity':1}},
    {selector:'edge.hl', style:{'width':3.2,'line-color':'#45b9a8','target-arrow-color':'#45b9a8','color':'#e4ebe9'}},
    {selector:'node.hl', style:{'border-width':3,'border-color':'#45b9a8'}},
  ];
}
function layoutOpts(animate){
  const base = {animate: animate && !reduced, animationDuration:950, animationEasing:'ease-in-out-cubic', padding:34, fit:true};
  if(ui.layout==='force') return {...base, name:'cose', nodeRepulsion:()=>12000, idealEdgeLength:()=>120, gravity:.3, randomize:false};
  if(ui.layout==='ring') return {...base, name:'circle', startAngle:-Math.PI/2};
  return {...base, name:'concentric', concentric:n=>n.degree(), levelWidth:()=>2, minNodeSpacing:34, startAngle:-Math.PI/2, equidistant:false};
}
function mountGraph(){
  const c = cur(), a = A(), el = $('#cy'); if(!el) return;
  if(typeof cytoscape==='undefined'){ el.innerHTML = '<div class="empty" style="margin:21px">The graph library didn\'t load. List view shows the same entities and relationships.</div>'; return; }
  const vis = new Set(), nodes = [], edges = [];
  const deg = {};
  a.edges.forEach(e=>{ if(e.kind!=='comention'){ deg[e.from]=(deg[e.from]||0)+1; deg[e.to]=(deg[e.to]||0)+1; } });
  a.entities.forEach(en=>{
    if(!GRAPH_TYPES.includes(en.type) || !ui.gTypes.has(en.type)) return;
    vis.add(en.key);
    const m = TYPE_META[en.type];
    nodes.push({data:{id:en.key, label:en.name, color:m.color, shape:m.shape, size:Math.min(55, 21 + (deg[en.key]||0)*5), st:entStatus(c,en.key), aiOnly:!!en.aiOnly}});
  });
  a.edges.forEach(ed=>{
    if(!vis.has(ed.from)||!vis.has(ed.to)) return;
    if(ed.kind==='comention' && !ui.showCo) return;
    edges.push({data:{id:ed.key, source:ed.from, target:ed.to, label:ed.label, st:edgeStatus(c,ed), kind:ed.kind}});
  });
  if(!nodes.length){ el.innerHTML = '<div class="empty" style="margin:21px">Nothing to map yet. Add evidence with names, organizations or addresses.</div>'; return; }
  const saved = ui.pos[c.id] || {};
  const allSaved = nodes.every(n=>saved[n.data.id]);
  const w = el.clientWidth || 600, h = el.clientHeight || 400;
  nodes.forEach(n=>{ n.position = saved[n.data.id] ? {...saved[n.data.id]} : {x: w/2 + (Math.random()-.5)*w*.9, y: h/2 + (Math.random()-.5)*h*.9}; });
  cy = cytoscape({container:el, elements:[...nodes, ...edges], style:cyStyle(), layout:{name:'preset', fit:allSaved, padding:34}, wheelSensitivity:.25, minZoom:.2, maxZoom:3, boxSelectionEnabled:false});
  if(!allSaved){ const first = !ui.animated[c.id]; ui.animated[c.id] = true; cy.layout(layoutOpts(true)).run(); if(!first) cy.fit(undefined,34); }
  cy.on('tap','node', e=>{ ui.sel = {type:'node', key:e.target.id()}; ui.path = null; refreshInspector(); });
  cy.on('tap','edge', e=>{ ui.sel = {type:'edge', key:e.target.id()}; ui.path = null; refreshInspector(); });
  cy.on('tap', e=>{ if(e.target===cy){ ui.sel = null; ui.path = null; cy.elements().removeClass('dim hl'); refreshInspector(); } });
  cy.on('dragfree','node', stashPos);
  applyGraphHighlight();
}
function applyGraphHighlight(){
  if(!cy) return;
  cy.elements().removeClass('dim hl').unselect();
  if(ui.path && ui.path.nodes){
    cy.elements().addClass('dim');
    ui.path.nodes.forEach(k=>cy.getElementById(k).removeClass('dim').addClass('hl'));
    ui.path.edges.forEach(k=>cy.getElementById(k).removeClass('dim').addClass('hl'));
  } else if(ui.sel){
    const el = cy.getElementById(ui.sel.key);
    if(el && el.length){ el.select(); if(ui.sel.type==='node'){ const nb = el.closedNeighborhood(); cy.elements().not(nb).addClass('dim'); } }
  }
}
function refreshInspector(){ const i = $('#insp'); if(i) i.innerHTML = inspector(cur(), A()); applyGraphHighlight(); }
function findPath(from, to){
  const c = cur(), a = A();
  const adj = {};
  a.edges.forEach(ed=>{
    if(ed.kind==='comention' && !ui.showCo) return;
    if(edgeStatus(c,ed)==='rejected') return;
    (adj[ed.from]=adj[ed.from]||[]).push([ed.to, ed.key]);
    (adj[ed.to]=adj[ed.to]||[]).push([ed.from, ed.key]);
  });
  const prev = {[from]:null}; const q = [from];
  while(q.length){ const n = q.shift(); if(n===to) break; (adj[n]||[]).forEach(([m,ek])=>{ if(!(m in prev)){ prev[m] = [n, ek]; q.push(m); } }); }
  if(!(to in prev)) return {from, to};
  const nodes = [to], edges = []; let k = to;
  while(prev[k]){ edges.unshift(prev[k][1]); nodes.unshift(prev[k][0]); k = prev[k][0]; }
  return {from, to, nodes, edges};
}

/* ---------- Timeline ---------- */
function timelineItems(c, a){
  const items = [];
  a.dates.forEach(d=>{
    const key = `${d.ev}|${d.si}|${d.s}`; const o = c.dateOverrides[key] || {};
    items.push({key, kind:'event', iso:o.date || d.iso, orig:d.iso, edited:!!o.date, excluded:!!o.excluded, ev:d.ev, m:{ev:d.ev, si:d.si, s:d.s, e:d.e, sentence:d.sentence}});
  });
  c.evidence.forEach(e=>{
    if(e.published) items.push({key:'pub|'+e.id, kind:'published', iso:e.published, ev:e.id});
    if(e.collected) items.push({key:'col|'+e.id, kind:'collected', iso:e.collected.slice(0,10), ev:e.id});
  });
  return items.sort((x,y)=>x.iso.localeCompare(y.iso));
}
function viewTimeline(c, a){
  const items = timelineItems(c,a).filter(i=>ui.tl[i.kind]);
  const dateContra = a.contradictions.filter(x=>x.attr.includes('date'));
  let lastYear = null;
  const KLAB = {event:'Event date in text', published:'Source published', collected:'Collected by you'};
  return `<div class="sect">
    <div class="head"><h2>Timeline</h2>
      <div class="row">${Object.keys(KLAB).map(k=>`<label class="row" style="font-size:12.5px;color:var(--muted)"><input type="checkbox" data-tlk="${k}" ${ui.tl[k]?'checked':''}> ${KLAB[k]}</label>`).join('')}</div></div>
    <p class="muted" style="font-size:13px;max-width:72ch">Event dates come from the text of each source. Publication and collection dates describe the source itself and are kept separate so a late report is never mistaken for a late event. Correct a misread date with the date field.</p>
    ${dateContra.length?`<div class="contra"><b>Conflicting dates</b>${dateContra.map(x=>`<p>${esc(nameOf(a,x.subject))}: ${esc(x.attr)} given as ${x.values.map(v=>esc(v.display)).join(' and ')}</p>`).join('')}</div>`:''}
    <div class="tl">${items.map(i=>{
      const y = i.iso.slice(0,4); const yr = y!==lastYear ? `<div class="year">${y}</div>` : ''; lastYear = y;
      const ev = evById(c, i.ev);
      return `${yr}<div class="tli k-${i.kind} ${i.excluded?'excluded':''}">
        <div class="d">${esc(i.iso)}${i.kind==='event'?`<input type="date" value="${esc(i.iso)}" data-dateov="${esc(i.key)}" aria-label="Correct date">`:''}</div>
        <div style="min-width:0;display:grid;gap:5px">
          <div class="row"><span class="chip ${i.kind==='event'?'teal':''}">${KLAB[i.kind]}</span>${i.edited?`<span class="chip warn">corrected from ${esc(i.orig)}</span>`:''}${i.kind==='event'?`<button class="btn sm ghost" data-act="tl-ex" data-k="${esc(i.key)}">${i.excluded?'Include':'Exclude'}</button>`:''}</div>
          ${i.kind==='event' ? passage(c,a,i.m) : `<div class="passage"><span class="src">${esc(ev.code)}</span>${esc(ev.title)}</div>`}
        </div></div>`; }).join('') || '<div class="empty">No dates found yet.</div>'}</div></div>`;
}

/* ---------- Contradictions ---------- */
function viewContra(c, a){
  if(!a.contradictions.length) return `<div class="sect"><h2>Contradictions</h2><div class="empty">No conflicting claims found. Vesica compares registered addresses and incorporation, registration, founding and dissolution dates for the same organization across sources.</div></div>`;
  return `<div class="sect"><div class="head"><h2>Contradictions</h2><span class="muted" style="font-size:13px">${a.contradictions.length} found. Different statements are not always contradictions. Each one stays open until you decide.</span></div>
    ${a.contradictions.map(x=>{
      const st = c.contraState[x.key] || {status:'open', note:''};
      const ex = EXPLAIN[x.attr] || EXPLAIN.default;
      const linked = c.reasoning.abductive.problems.find(p=>p.contra===x.key);
      return `<article class="contra">
        <div class="head"><div><p class="eyebrow">${esc(x.attr)}</p><h3 style="font-size:19px">${esc(nameOf(a,x.subject))}</h3></div>
          <select data-contrast="${esc(x.key)}" aria-label="Contradiction status">${['open','explained','confirmed conflict','not a contradiction'].map(s=>`<option ${st.status===s?'selected':''}>${s}</option>`).join('')}</select></div>
        <div class="vs">${x.values.map((v,i)=>`${i?'<div class="x">≠</div>':''}<div class="side"><div class="v">${esc(v.display)}</div>${v.claims.map(cl=>{ const ev = evById(c,cl.ev); return `${passage(c,a,{ev:cl.ev, si:cl.si, s:0, e:cl.sentence.length, sentence:cl.sentence})}<p class="faint mono" style="font-size:11px">published ${esc(ev.published||'unknown')} · collected ${fmtTime(ev.collected)}</p>`; }).join('')}</div>`).join('')}</div>
        <div><p class="eyebrow" style="margin-bottom:5px">Possible explanations to test</p><ul style="margin:0;padding-left:18px;font-size:13px;display:grid;gap:3px">${ex.map(e=>`<li>${esc(e)}</li>`).join('')}</ul></div>
        <label class="f"><span>Your note</span><textarea rows="2" data-contranote="${esc(x.key)}">${esc(st.note||'')}</textarea></label>
        <div class="row"><button class="btn" data-act="contra-ach" data-k="${esc(x.key)}">${linked?'Open hypothesis comparison':'Compare explanations'}</button><span class="faint" style="font-size:12px">Uses abductive reasoning to weigh explanations against the evidence.</span>${P.discussBtn?P.discussBtn('contra:'+x.key, `${nameOf(a,x.subject)}: ${x.attr}`):''}</div>
      </article>`; }).join('')}</div>`;
}

/* ---------- Reasoning ---------- */
function viewReasoning(c, a){
  const r = c.reasoning, mode = r.mode;
  const M = [['deductive','Deductive','What must follow'],['inductive','Inductive','What patterns show'],['abductive','Abductive','What best explains'],['compare','Compare all','Side by side']];
  let body = '';
  if(mode==='deductive') body = `<div class="rgrid">
      <div class="sect" style="gap:13px">
        <label class="f"><span>Premises, one per line</span><textarea rows="8" class="mono" data-bind="reasoning.deductive.premises" data-re="out">${esc(r.deductive.premises)}</textarea></label>
        <details class="more"><summary>Sentence forms the checker understands</summary><div class="mono faint" style="font-size:11.5px;line-height:1.8;margin-top:8px">Every C must P · All C are P · No C is P<br>X is a C · X belongs to G · X is not P<br>If A then B<br>Singular and plural forms match. Tag a source with [E2]. Lines without a tag are treated as assumptions.</div></details>
        <label class="f"><span>Conclusion to test</span><input type="text" data-bind="reasoning.deductive.goal" data-re="out" value="${esc(r.deductive.goal)}"></label>
        <div class="row">${['Meridian Freight Holdings Ltd is subject to registrar audit','Kestrel Advisory LLC must file an annual return'].map(g=>`<button class="btn sm ghost" data-act="ded-goal" data-g="${esc(g)}">${esc(g)}</button>`).join('')}</div>
      </div>
      <div id="rout"></div></div>`;
  if(mode==='inductive'){
    const ds = c.evidence.filter(isStructured);
    const ind = r.inductive; const ev = ds.find(e=>e.id===ind.evId) || ds[0];
    const t = ev ? tableOf(ev) : {cols:[], rows:[]};
    const vals = ind.col ? [...new Set(t.rows.map(x=>x[ind.col]).filter(v=>v!==''&&v!==undefined))].slice(0,60) : [];
    body = ds.length ? `<div class="rgrid">
      <div class="sect" style="gap:13px">
        <label class="f"><span>Dataset</span><select data-bind="reasoning.inductive.evId" data-re="view">${ds.map(e=>`<option value="${e.id}" ${ev&&ev.id===e.id?'selected':''}>${esc(e.code)} · ${esc(e.title)}</option>`).join('')}</select></label>
        <label class="f"><span>Observed attribute</span><select data-bind="reasoning.inductive.col" data-re="view"><option value="">Choose a column</option>${t.cols.map(cn=>`<option ${ind.col===cn?'selected':''}>${esc(cn)}</option>`).join('')}</select></label>
        <label class="f"><span>Value to count</span><select data-bind="reasoning.inductive.val" data-re="out"><option value="">Choose a value</option>${vals.map(v=>`<option ${ind.val===v?'selected':''}>${esc(v)}</option>`).join('')}</select></label>
        <label class="f"><span>Compare across (optional)</span><select data-bind="reasoning.inductive.split" data-re="out"><option value="">No grouping</option>${t.cols.filter(x=>x!==ind.col).map(cn=>`<option ${ind.split===cn?'selected':''}>${esc(cn)}</option>`).join('')}</select></label>
        <label class="f"><span>Population you want to generalize to</span><input type="text" data-bind="reasoning.inductive.population" data-re="out" value="${esc(ind.population||'')}" placeholder="e.g. all contractors in Registry A"></label>
        <label class="row" style="font-size:13px"><input type="checkbox" data-bindcheck="reasoning.inductive.random" ${ind.random?'checked':''}> These rows were drawn at random from that population</label>
      </div><div id="rout"></div></div>` : `<div class="empty">Inductive reasoning works on structured observations. Add a CSV or JSON source on the Evidence tab.</div>`;
  }
  if(mode==='abductive'){
    const ab = r.abductive; const p = ab.problems.find(x=>x.id===ab.active) || ab.problems[0];
    if(!p) body = `<div class="empty">No explanation problems yet. <button class="btn sm" data-act="ach-new">Start one</button> or open one from a contradiction.</div>`;
    else {
      const pi = ab.problems.indexOf(p);
      body = `<div class="sect" style="gap:13px">
        <div class="row"><select data-bind="reasoning.abductive.active" data-re="view" style="flex:1 1 220px" aria-label="Problem">${ab.problems.map(x=>`<option value="${x.id}" ${x.id===p.id?'selected':''}>${esc(x.title)}</option>`).join('')}</select><button class="btn sm" data-act="ach-new">New problem</button>${P.discussBtn?P.discussBtn('ach:'+p.id, p.title):''}</div>
        <label class="f"><span>Observation to explain</span><textarea rows="2" data-bind="reasoning.abductive.problems.${pi}.observation">${esc(p.observation)}</textarea></label>
        <div class="tbl-wrap"><table class="ach"><thead><tr><th style="min-width:200px">Evidence</th>${p.hypotheses.map((h,hi)=>`<th style="min-width:118px"><textarea rows="2" data-bind="reasoning.abductive.problems.${pi}.hypotheses.${hi}.name" data-re="out" aria-label="Hypothesis ${hi+1}" style="width:100%;font-size:12px;resize:none;font-family:var(--body);text-transform:none;letter-spacing:0">${esc(h.name)}</textarea><button class="btn sm ghost faintbtn" data-act="ach-delh" data-i="${hi}">Remove</button></th>`).join('')}<th><button class="btn sm" data-act="ach-addh">+ Hypothesis</button></th></tr></thead>
          <tbody id="achbody">${achRows(p,pi)}</tbody></table></div>
        <div class="row"><input type="text" id="ach-evtext" placeholder="New evidence or observation" style="flex:2 1 200px"><select id="ach-evref" style="flex:0 1 90px" aria-label="Source">${['',...c.evidence.map(e=>e.code)].map(x=>`<option>${x}</option>`).join('')}</select><button class="btn sm" data-act="ach-adde">Add evidence row</button></div>
        <p class="faint" style="font-size:12.5px">Tap a cell to cycle Consistent, Inconsistent, Neutral. Hypotheses are ranked by how few items contradict them, following Heuer's analysis of competing hypotheses. Evidence that fits every hypothesis equally does not help choose between them.</p>
        <div id="rout"></div></div>`;
    }
  }
  if(mode==='compare') body = `<div id="rout"></div>`;
  return `<div class="sect">
    <div class="head"><h2>Reasoning</h2></div>
    <div class="modes" role="tablist">${M.map(([k,l,s])=>`<button class="mode ${mode===k?'on':''}" data-act="mode" data-m="${k}" role="tab" aria-selected="${mode===k}">${l}<small>${s}</small></button>`).join('')}</div>
    ${body}</div>`;
}
function achRows(p, pi){
  const sc = scoreACH(p);
  return p.evidence.map((e,ei)=>`<tr class="${sc.nonDiagnostic.includes(e.id)?'nondiag':''}"><td><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${e.ref?`<span class="code">${esc(e.ref)}</span>`:'<span class="chip warn">no source</span>'}<span>${esc(e.text)}${sc.nonDiagnostic.includes(e.id)?' <span class="faint" style="font-size:11px">(not diagnostic)</span>':''}</span></div><button class="btn sm ghost faintbtn" data-act="ach-dele" data-i="${ei}">Remove</button></td>${p.hypotheses.map(h=>{ const v = (p.ratings||{})[h.id+'|'+e.id] || 'N'; return `<td class="cell"><button class="rate ${v}" data-act="ach-rate" data-h="${h.id}" data-e="${e.id}" aria-label="${esc(h.name)} vs ${esc(e.text)}: ${v}">${v}</button></td>`; }).join('')}<td></td></tr>`).join('');
}
function renderReasonOut(){
  const o = $('#rout'); if(!o) return;
  const c = cur(), r = c.reasoning;
  if(r.mode==='deductive') o.innerHTML = dedOut(c);
  if(r.mode==='inductive') o.innerHTML = indOut(c);
  if(r.mode==='abductive') o.innerHTML = abdOut(c);
  if(r.mode==='compare') o.innerHTML = cmpOut(c);
}
function dedOut(c){
  const d = deduce(c.reasoning.deductive.premises, c.reasoning.deductive.goal);
  const codes = new Set(c.evidence.map(e=>e.code));
  const TL = {universal:'Rule', fact:'Fact', conditional:'If-then'};
  const prem = d.prem.map(p=>`<div class="premise"><span class="id">${p.id}</span><span>${esc(p.raw.replace(/\[[^\]]*\]/g,'').trim())}<br><span class="faint" style="font-size:11.5px">${TL[p.type]}${p.type==='fact'&&p.atom.kind==='prop'?' · plain statement':''}</span></span>${p.src?(codes.has(p.src)?`<span class="code">${esc(p.src)}</span>`:`<span class="chip bad">${esc(p.src)} not found</span>`):'<span class="chip warn">assumption</span>'}</div>`).join('');
  let v = '';
  const g = d.goal;
  if(g){
    const chain = (g.chain||[]).map((s,i)=>{ const pr = d.prem.find(x=>x.id===s.rule); return `<div class="step"><span class="n">${i+1}</span><div>${esc(d.pretty(s.key))}<br><span class="faint" style="font-size:12px">from ${esc(s.rule)}${s.from.length?' and '+s.from.map(f=>esc(d.pretty(f))).join(', '):''} · ${esc(s.name)}</span></div></div>`; }).join('');
    const assum = d.prem.filter(p=>!p.src && (g.used||[]).includes(p.id)).map(p=>p.id);
    if(g.verdict==='valid') v = `<div class="verdict valid"><span class="eyebrow">Conclusion</span><div class="vh">Valid. It follows necessarily from ${esc((g.used||[]).join(', '))}.</div>${chain}<p class="muted" style="font-size:13px">Valid means true <i>if</i> the premises are true. ${assum.length?`${assum.join(', ')} ${assum.length===1?'has':'have'} no source, so the conclusion is only as strong as ${assum.length===1?'that assumption':'those assumptions'}.`:'Every premise it rests on is tagged to a source.'}</p></div>`;
    else if(g.verdict==='premise') v = `<div class="verdict valid"><span class="eyebrow">Conclusion</span><div class="vh">This is already one of your premises.</div></div>`;
    else if(g.verdict==='refuted') v = `<div class="verdict refuted"><span class="eyebrow">Conclusion</span><div class="vh">The premises imply the opposite.</div>${chain}</div>`;
    else v = `<div class="verdict nd"><span class="eyebrow">Conclusion</span><div class="vh">Does not follow from these premises.</div>${g.fallacy?`<p style="color:var(--bad);font-size:13px">${esc(g.fallacy)}</p>`:''}${g.missing&&g.missing.length?`<p class="muted" style="font-size:13px">It would follow if you could source a premise such as:</p><ul style="margin:0;padding-left:18px;font-size:13px">${g.missing.map(m=>`<li>${esc(m)}</li>`).join('')}</ul>`:'<p class="muted" style="font-size:13px">No rule in the premises leads to this conclusion.</p>'}</div>`;
  }
  const inc = d.inconsistencies.length ? `<div class="verdict incons"><span class="eyebrow">Inconsistency</span><div class="vh">The premises contradict each other.</div>${d.inconsistencies.map(k=>`<p>${esc(d.pretty(k))} and its negation both follow.</p>`).join('')}</div>` : '';
  const derived = d.derived.length ? `<div><p class="eyebrow" style="margin-bottom:5px">Everything that follows</p>${d.derived.map(f=>`<div class="step"><span class="n">⊢</span><div>${esc(d.pretty(f.key))} <span class="faint" style="font-size:12px">via ${esc(f.why.rule)}</span></div></div>`).join('')}</div>` : '';
  return `<div class="sect" style="gap:13px">${inc}${v}<div><p class="eyebrow" style="margin-bottom:5px">Premises as read</p>${prem}</div>${derived}<p class="faint" style="font-size:12px">Checked by a rule engine (universal instantiation, modus ponens, modus tollens), not a language model. It reads sentences literally apart from plurals: two wordings of the same idea count as different terms.</p></div>`;
}
function indOut(c){
  const ind = c.reasoning.inductive; const ev = c.evidence.find(e=>e.id===ind.evId) || c.evidence.find(isStructured);
  if(!ev || !ind.col || !ind.val) return `<div class="empty">Choose an attribute and a value to count.</div>`;
  const t = tableOf(ev); const r = induce(t, ind.col, ind.val, ind.split);
  const pct = x => (x*100).toFixed(1)+'%';
  const ci = `<div class="ci" aria-hidden="true"><div class="track"></div><div class="rng" style="left:${r.ci[0]*100}%;width:${(r.ci[1]-r.ci[0])*100}%"></div><div class="pt" style="left:calc(${r.p*100}% - 1px)"></div></div><div class="row mono faint" style="justify-content:space-between;font-size:10.5px"><span>0%</span><span>50%</span><span>100%</span></div>`;
  const groups = r.groups ? `<div><p class="eyebrow" style="margin-bottom:8px">By ${esc(ind.split)}</p><div class="tbl-wrap"><table><tr><th>${esc(ind.split)}</th><th class="num">Count</th><th class="num">Share</th><th style="width:40%">Share and 95% interval</th></tr>${r.groups.map(g=>`<tr><td>${esc(g.key)}</td><td class="num">${g.k} / ${g.n}</td><td class="num">${pct(g.p)}</td><td><div class="bar"><b style="left:${g.ci[0]*100}%;width:${(g.ci[1]-g.ci[0])*100}%"></b><i style="width:${g.p*100}%;opacity:.85"></i></div></td></tr>`).join('')}</table></div></div>` : '';
  const pop = ind.population || 'the wider population';
  const pred = ind.random
    ? `If these rows are a random sample of ${esc(pop)}, the true share is plausibly between ${pct(r.ci[0])} and ${pct(r.ci[1])}.`
    : `Not stated to be a random sample. This describes these ${r.n} rows only. Generalizing to ${esc(pop)} needs evidence about how the rows were selected.`;
  return `<div class="sect" style="gap:13px">
    <div class="verdict"><span class="eyebrow">Observed frequency</span>
      <div><span class="big">${r.k}<span class="faint"> / ${r.n}</span></span> <span class="muted">rows have ${esc(ind.col)} = ${esc(ind.val)}</span></div>
      <div class="vh tnum">${pct(r.p)} <span class="muted" style="font-size:14px">95% Wilson interval ${pct(r.ci[0])} to ${pct(r.ci[1])}</span></div>${ci}
      <p style="font-size:13px">${pred}</p></div>
    ${r.warnings.map(w=>`<p class="chip warn" style="white-space:normal;border-radius:5px;padding:5px 9px">${esc(w)}</p>`).join('')}
    ${groups}
    <div><p class="eyebrow" style="margin-bottom:5px">Exceptions (${r.exceptions.length})</p><div class="tbl-wrap"><table><tr>${t.cols.map(cn=>`<th>${esc(cn)}</th>`).join('')}</tr>${r.exceptions.slice(0,10).map(x=>`<tr>${t.cols.map(cn=>`<td>${esc(x[cn])}</td>`).join('')}</tr>`).join('')}</table></div></div>
    <p class="faint" style="font-size:12px">A pattern is a lead for explanation, not a cause. ${r.groups?'Before reading meaning into group differences, ask what else differs between the groups. For example, recently incorporated companies may simply not have reached their first filing deadline.':''}</p></div>`;
}
function abdOut(c){
  const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active) || ab.problems[0]; if(!p) return '';
  const sc = scoreACH(p);
  return `<div class="rgrid" style="grid-template-columns:minmax(0,1.618fr) minmax(0,1fr)">
    <div class="verdict"><span class="eyebrow">Ranking · fewest inconsistencies first</span>
      <div class="rank">${sc.ranked.map((x,i)=>`<div class="rankrow"><span class="pos">${i+1}</span><span>${esc(x.h.name)}${i===0?' <span class="chip teal">leading, not established</span>':''}</span><span class="mono" style="font-size:12px"><span style="color:var(--bad)">${x.I} I</span> · <span style="color:var(--ok)">${x.C} C</span></span></div>`).join('')}</div>
      ${sc.tie?'<p style="font-size:13px;color:var(--warn)">The top hypotheses are tied. Collect discriminating evidence before preferring one.</p>':''}
      <p class="muted" style="font-size:13px">${sc.nonDiagnostic.length} of ${p.evidence.length} evidence rows fit every hypothesis equally and don't help decide.</p></div>
    <div class="sect" style="gap:8px"><p class="eyebrow">What would tell them apart</p>${p.hypotheses.map((h,hi)=>`<label class="f"><span>${esc(h.name)}</span><input type="text" value="${esc(h.test||'')}" data-bind="reasoning.abductive.problems.${c.reasoning.abductive.problems.indexOf(p)}.hypotheses.${hi}.test" placeholder="A record or check that would confirm or rule this out"></label>`).join('')}</div></div>`;
}
function cmpOut(c){
  const a = A();
  const d = deduce(c.reasoning.deductive.premises, c.reasoning.deductive.goal);
  const ind = c.reasoning.inductive; const ev = c.evidence.find(e=>e.id===ind.evId);
  const r = ev && ind.col && ind.val ? induce(tableOf(ev), ind.col, ind.val, ind.split) : null;
  const p = c.reasoning.abductive.problems.find(x=>x.id===c.reasoning.abductive.active) || c.reasoning.abductive.problems[0];
  const sc = p ? scoreACH(p) : null;
  const unsourced = d.prem.filter(x=>!x.src).map(x=>x.id);
  return `<div class="cmp">
    <div class="col" style="--c:var(--teal)"><h3>Deductive</h3><dl>
      <dt>Necessary conclusions</dt><dd>${d.derived.length?d.derived.map(f=>esc(d.pretty(f.key))).join('<br>'):'None yet'}</dd>
      <dt>Premises</dt><dd>${d.prem.length} (${d.prem.length-unsourced.length} sourced)</dd>
      <dt>Logical validity</dt><dd>${d.goal?({valid:'Test conclusion is valid',premise:'Test conclusion is a premise',refuted:'Premises imply the opposite','not-derivable':'Test conclusion does not follow'})[d.goal.verdict]:'No conclusion under test'}${d.inconsistencies.length?' · premises inconsistent':''}</dd>
      <dt>Missing premises</dt><dd>${d.goal&&d.goal.missing&&d.goal.missing.length?d.goal.missing.map(esc).join('<br>'):unsourced.length?'Unsourced: '+unsourced.join(', '):'None identified'}</dd></dl></div>
    <div class="col" style="--c:var(--violet)"><h3>Inductive</h3><dl>
      <dt>Observed pattern</dt><dd>${r?`${r.k} of ${r.n} rows (${(r.p*100).toFixed(1)}%) have ${esc(ind.col)} = ${esc(ind.val)}`:'No dataset selected'}</dd>
      <dt>Sample</dt><dd>${r?`n = ${r.n}, ${ind.random?'stated random':'selection method unknown'}`:'—'}</dd>
      <dt>Statistical uncertainty</dt><dd>${r?`95% interval ${(r.ci[0]*100).toFixed(1)}% to ${(r.ci[1]*100).toFixed(1)}%`:'—'}</dd>
      <dt>Exceptions</dt><dd>${r?`${r.exceptions.length} rows${r.groups?'; '+r.groups.filter(g=>g.p<r.p-.25).map(g=>esc(g.key)).join(', ')+' fall well below the overall rate':''}`:'—'}</dd></dl></div>
    <div class="col" style="--c:var(--warn)"><h3>Abductive</h3><dl>
      <dt>Competing explanations</dt><dd>${p?p.hypotheses.length+' for: '+esc(p.title):'None'}</dd>
      <dt>Leading hypothesis</dt><dd>${sc&&sc.ranked[0]?esc(sc.ranked[0].h.name)+(sc.tie?' (tied)':'')+'. Plausible, not established.':'—'}</dd>
      <dt>Explanatory strength</dt><dd>${sc?sc.ranked.slice(0,3).map(x=>`${esc(x.h.name)}: ${x.I} inconsistent, ${x.C} consistent`).join('<br>'):'—'}</dd>
      <dt>Missing evidence</dt><dd>${p?p.hypotheses.filter(h=>h.test).slice(0,3).map(h=>esc(h.test)).join('<br>')||'No tests written':'—'}</dd></dl></div>
  </div>
  <p class="muted" style="font-size:13px;margin-top:21px;max-width:72ch">The three methods answer different questions and are not meant to agree. Deduction tells you what is certain given your premises. Induction tells you how common something is in what you observed. Abduction tells you which story fits best so far and what to check next.</p>`;
}

/* ---------- Tasks ---------- */
function suggestions(c, a){
  const out = [];
  a.contradictions.forEach(x=>{ const st = c.contraState[x.key]; if(st && st.status && st.status!=='open') return; out.push({key:'contra|'+x.key, text:`Resolve conflicting ${x.attr} for ${nameOf(a,x.subject)}`, why:`${x.values.length} different values across sources`}); });
  [...a.edges.values()].filter(ed=>ed.kind==='claim' && edgeStatus(c,ed)==='source claim' && (ed.from.startsWith('person:')||ed.label==='paid'||ed.label==='shareholder of')).forEach(ed=>{
    out.push({key:'verify|'+ed.key, text:`Verify: ${nameOf(a,ed.from)} ${ed.label} ${nameOf(a,ed.to)}`, why:`Stated in ${[...new Set(ed.mentions.map(m=>evCode(c,m.ev)))].join(', ')} only. Not yet checked against an independent record.`});
  });
  [...a.entities.values()].filter(e=>e.type==='person'||e.type==='org').forEach(e=>{ const s = new Set(e.mentions.map(m=>m.ev)); if(s.size===1 && entStatus(c,e.key)==='extracted') out.push({key:'single|'+e.key, text:`Corroborate ${e.name}`, why:`Appears in ${evCode(c,[...s][0])} only`}); });
  return out.filter(s=>!c.dismissed.includes(s.key) && !c.tasks.some(t=>t.sugg===s.key)).slice(0,6);
}
function viewTasks(c, a){
  const sg = suggestions(c, a);
  const open = c.tasks.filter(t=>!t.done), done = c.tasks.filter(t=>t.done);
  const row = t => `<div class="task ${t.done?'done':''}"><input type="checkbox" data-task="${t.id}" ${t.done?'checked':''} aria-label="Done"><span class="tx">${esc(t.text)}</span><button class="btn sm ghost danger" data-act="del-task" data-id="${t.id}">Remove</button></div>`;
  return `<div class="rgrid" style="grid-template-columns:minmax(0,1.618fr) minmax(0,1fr)">
    <div class="sect" style="gap:13px">
      <h2>Tasks</h2>
      ${sg.length?`<div class="sect" style="gap:8px"><p class="eyebrow">Suggested next steps · generated by rules from the case</p>${sg.map(s=>`<div class="sugg"><div><div>${esc(s.text)}</div><div class="faint" style="font-size:12px">${esc(s.why)}</div></div><div class="row" style="flex-wrap:nowrap"><button class="btn sm" data-act="sugg-ok" data-k="${esc(s.key)}" data-t="${esc(s.text)}">Add</button><button class="btn sm ghost" data-act="sugg-no" data-k="${esc(s.key)}">Dismiss</button></div></div>`).join('')}</div>`:''}
      <div class="row"><input type="text" id="task-new" placeholder="Add a research task and press Enter" style="flex:1 1 220px"><button class="btn" data-act="add-task">Add</button></div>
      <div>${open.map(row).join('') || '<p class="muted" style="font-size:13px">No open tasks.</p>'}</div>
      ${done.length?`<details class="more"><summary>${done.length} completed</summary>${done.map(row).join('')}</details>`:''}
    </div>
    <div class="sect" style="gap:13px"><h3>Activity</h3><div class="log">${c.log.slice(0,80).map(l=>`<div><time>${fmtTime(l.t)}</time><span>${esc(l.msg)}</span></div>`).join('')}</div></div>
  </div>`;
}

/* ---------- Report & export ---------- */
function buildReport(c){
  const a = A(); const L = [];
  const codes = ms => [...new Set(ms.map(m=>evCode(c,m.ev)))].join(', ');
  L.push(`# ${c.title}`, '');
  L.push(`Generated ${new Date().toISOString().slice(0,16).replace('T',' ')} UTC with Vesica (prototype). Status: ${c.status}.${c.demo?' All material in this case is fictional.':''}`, '');
  L.push('## Overview', '', c.description || 'No description recorded.', '');
  if(c.tags.length) L.push(`Tags: ${c.tags.join(', ')}`, '');
  L.push('## Research questions', '', ...(c.questions.length ? c.questions.map(q=>`- ${q}`) : ['- None recorded']), '');
  L.push('## Methodology', '',
    '- Sources were stored with collection time, source reference and a SHA-256 hash of the exact content analyzed.',
    '- Entities were extracted with deterministic pattern rules. Relationships were recorded only where a sentence states one explicitly (for example "director of", "paid", "registered at"). Names appearing together were not treated as related.',
    '- Every relationship carries a status: source claim (stated in a source), verified (checked by the analyst), disputed, rejected, or hypothesis (proposed by the analyst).',
    ...(Object.keys(c.aiRuns||{}).length?['- Some sources were also processed by a language model. Its suggestions were kept only when the quoted passage appears verbatim in the source, and are reported separately as AI interpretations.']:[]),
    '- Contradictions were detected by comparing registered addresses and incorporation-type dates for the same organization across sources.',
    '- Deductive conclusions were checked by a rule engine. Inductive figures use Wilson score intervals. Explanations were compared with an analysis-of-competing-hypotheses matrix.', '');
  L.push('## Evidence inventory', '');
  c.evidence.forEach(e=>L.push(`- **${e.code}** ${e.title}. Source: ${e.source||'not recorded'}. Published: ${e.published||'unknown'}. Collected: ${fmtTime(e.collected)} UTC. SHA-256: \`${e.hash}\``));
  L.push('');
  const edges = [...a.edges.values()].filter(e=>e.kind!=='comention');
  const by = st => edges.filter(e=>edgeStatus(c,e)===st);
  L.push('## Verified findings', '');
  const vEnt = [...a.entities.values()].filter(e=>entStatus(c,e.key)==='verified');
  const vEd = by('verified');
  if(!vEnt.length && !vEd.length) L.push('- No findings have been verified yet.');
  vEd.forEach(e=>L.push(`- ${nameOf(a,e.from)} ${e.label} ${nameOf(a,e.to)} (${codes(e.mentions)||'analyst'})`));
  vEnt.forEach(e=>L.push(`- Entity confirmed: ${e.name} (${TYPE_META[e.type]?.label||e.type})`));
  L.push('', '## Relationships stated in sources (not independently verified)', '');
  by('source claim').forEach(e=>L.push(`- ${nameOf(a,e.from)} ${e.label} ${nameOf(a,e.to)} (${codes(e.mentions)})`));
  if(by('disputed').length){ L.push('', '### Disputed', ''); by('disputed').forEach(e=>L.push(`- ${nameOf(a,e.from)} ${e.label} ${nameOf(a,e.to)} (${codes(e.mentions)||'analyst'})`)); }
  const aiEd = by('AI interpretation');
  if(aiEd.length){ L.push('', '## AI interpretations (unverified)', '', 'Suggested by a language model. Each quote was checked to appear verbatim in the source; the relationship itself has not been verified.', ''); aiEd.forEach(e=>L.push(`- ${nameOf(a,e.from)} ${e.label} ${nameOf(a,e.to)} (${codes(e.mentions)})`)); }
  L.push('', '## Unverified hypotheses', '');
  const hyp = by('hypothesis');
  hyp.forEach(e=>L.push(`- ${nameOf(a,e.from)} ${e.label} ${nameOf(a,e.to)} (analyst hypothesis)`));
  c.reasoning.abductive.problems.forEach(p=>{ const sc = scoreACH(p); if(sc.ranked[0]) L.push(`- ${p.title}: leading explanation is "${sc.ranked[0].h.name}" (${sc.ranked[0].I} inconsistent, ${sc.ranked[0].C} consistent items${sc.tie?', tied with another hypothesis':''}). This is the best fit so far, not an established fact.`); });
  if(!hyp.length && !c.reasoning.abductive.problems.length) L.push('- None recorded.');
  L.push('', '## Contradictions', '');
  if(!a.contradictions.length) L.push('- None detected.');
  a.contradictions.forEach(x=>{ const st = c.contraState[x.key]||{}; L.push(`- ${nameOf(a,x.subject)}, ${x.attr}: ${x.values.map(v=>`"${v.display}" (${[...new Set(v.claims.map(cl=>evCode(c,cl.ev)))].join(', ')})`).join(' vs ')}. Status: ${st.status||'open'}.${st.note?' Note: '+st.note:''}`); });
  L.push('', '## Timeline', '');
  timelineItems(c,a).filter(i=>i.kind==='event'&&!i.excluded).forEach(i=>L.push(`- ${i.iso}: ${i.m.sentence.replace(/^FICTIONAL TRAINING MATERIAL\.\s*/,'')} (${evCode(c,i.ev)}${i.edited?', date corrected by analyst':''})`));
  L.push('', '## Reasoning', '', '### Deductive', '');
  const d = deduce(c.reasoning.deductive.premises, c.reasoning.deductive.goal);
  d.prem.forEach(p=>L.push(`- ${p.id}: ${p.raw.replace(/\[[^\]]*\]/g,'').trim()} ${p.src?`(${p.src})`:'(assumption, no source)'}`));
  if(d.goal) L.push('', `Conclusion tested: "${d.goal.text}". Result: ${({valid:'valid, follows necessarily from the premises',premise:'stated as a premise',refuted:'the premises imply the opposite','not-derivable':'does not follow from the premises'})[d.goal.verdict]}.`);
  const ind = c.reasoning.inductive, iev = c.evidence.find(e=>e.id===ind.evId);
  if(iev && ind.col && ind.val){ const r = induce(tableOf(iev), ind.col, ind.val, ind.split); L.push('', '### Inductive', '', `In ${iev.code}, ${r.k} of ${r.n} rows (${(r.p*100).toFixed(1)}%) have ${ind.col} = ${ind.val}; 95% Wilson interval ${(r.ci[0]*100).toFixed(1)}% to ${(r.ci[1]*100).toFixed(1)}%. ${ind.random?'Rows stated to be a random sample.':'Rows are not stated to be a random sample, so the figure describes these rows only.'}`); if(r.groups) r.groups.forEach(g=>L.push(`- ${ind.split} ${g.key}: ${g.k}/${g.n}`)); }
  L.push('', '## Open tasks', '');
  const open = c.tasks.filter(t=>!t.done); L.push(...(open.length ? open.map(t=>`- ${t.text}`) : ['- None']));
  L.push('', '## Limitations', '',
    '- Extraction is rule-based and will miss entities phrased unusually and some pronoun references.',
    '- Sources were not independently authenticated unless marked verified.',
    '- Absence of a relationship in this report does not mean the relationship does not exist.', '');
  L.push('## Recommended further investigation', '');
  suggestions(c,a).forEach(s=>L.push(`- ${s.text}. ${s.why}`));
  c.reasoning.abductive.problems.forEach(p=>p.hypotheses.filter(h=>h.test).forEach(h=>L.push(`- To test "${h.name}": ${h.test}`)));
  return L.join('\n');
}
function mdToHtml(md){
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/`(.+?)`/g,'<code class="hash">$1</code>');
  let html = '', inList = false;
  md.split('\n').forEach(line=>{
    const li = line.startsWith('- ');
    if(inList && !li){ html += '</ul>'; inList = false; }
    if(line.startsWith('### ')) html += `<h3 style="margin-top:13px">${inline(line.slice(4))}</h3>`;
    else if(line.startsWith('## ')) html += `<h2 style="margin-top:21px;font-size:19px;border-top:1px solid var(--line);padding-top:13px">${inline(line.slice(3))}</h2>`;
    else if(line.startsWith('# ')) html += `<h1 style="font-size:28px">${inline(line.slice(2))}</h1>`;
    else if(li){ if(!inList){ html += '<ul style="padding-left:18px;margin:5px 0;display:grid;gap:4px">'; inList = true; } html += `<li>${inline(line.slice(2))}</li>`; }
    else if(line.trim()) html += `<p style="margin:5px 0">${inline(line)}</p>`;
  });
  if(inList) html += '</ul>';
  return html;
}
function viewReport(c){
  return `<div class="sect"><div class="head"><h2>Report</h2><div class="row"><button class="btn primary" data-act="copy-report">Copy as Markdown</button>${P.on?'<button class="btn" data-act="print-report">Save as PDF</button>':''}<button class="btn" data-act="export">More export formats</button></div></div>
    <p class="muted" style="font-size:13px">Built from the current state of the case. Evidence, documented claims, verified findings and hypotheses stay in separate sections.</p>
    <article class="panel report-print" style="padding:var(--s5);max-width:80ch;line-height:1.6">${mdToHtml(buildReport(c))}</article></div>`;
}
function csvCell(s){ s = String(s??''); return /[",\n]/.test(s) ? '"'+s.replace(/"/g,'""')+'"' : s; }
function exportModal(){
  const c = cur(), a = A();
  const formats = {
    'Report (Markdown)': ()=>buildReport(c),
    'Case (JSON)': ()=>JSON.stringify({vesica:1, exported:new Date().toISOString(), case:c}, null, 2),
    'Entities (CSV)': ()=>'key,type,name,status,sources\n'+[...a.entities.values()].map(e=>[e.key,e.type,e.name,entStatus(c,e.key),[...new Set(e.mentions.map(m=>evCode(c,m.ev)))].join(' ')].map(csvCell).join(',')).join('\n'),
    'Relationships (CSV)': ()=>'from,relationship,to,status,sources\n'+[...a.edges.values()].filter(e=>e.kind!=='comention').map(e=>[nameOf(a,e.from),e.label,nameOf(a,e.to),edgeStatus(c,e),[...new Set(e.mentions.map(m=>evCode(c,m.ev)))].join(' ')].map(csvCell).join(',')).join('\n'),
    'Evidence inventory (CSV)': ()=>'code,title,kind,source,published,collected,sha256\n'+c.evidence.map(e=>[e.code,e.title,e.kind,e.source,e.published,e.collected,e.hash].map(csvCell).join(',')).join('\n'),
    'Timeline (CSV)': ()=>'date,kind,source,text\n'+timelineItems(c,a).map(i=>[i.iso,i.kind,evCode(c,i.ev),i.m?i.m.sentence:''].map(csvCell).join(',')).join('\n'),
  };
  ui.exportFmt = ui.exportFmt && formats[ui.exportFmt] ? ui.exportFmt : 'Report (Markdown)';
  modal(`<div class="head"><h2>Export</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <div class="row"><select id="exfmt" aria-label="Format">${Object.keys(formats).map(k=>`<option ${k===ui.exportFmt?'selected':''}>${k}</option>`).join('')}</select><button class="btn primary" data-act="copy-export">Copy</button></div>
    <textarea class="out" readonly id="exout">${esc(formats[ui.exportFmt]())}</textarea>
    <p class="faint" style="font-size:12px">Paste into a file of the matching type. The case JSON can be imported back into Vesica on any browser.</p>`);
}
function importModal(){
  modal(`<div class="head"><h2>Import a case</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <p class="muted" style="font-size:13px">Paste a case exported from Vesica, or load the .json file.</p>
    <label class="btn sm" style="cursor:pointer;justify-self:start">Load a file<input type="file" id="imp-file" accept=".json,application/json" hidden></label>
    <textarea class="out" id="imp-text" placeholder="{ &quot;vesica&quot;: 1, &quot;case&quot;: { … } }"></textarea>
    <div class="row"><button class="btn primary" data-act="do-import">Import</button><span id="imp-err" style="color:var(--bad);font-size:12.5px"></span></div>`);
}
function methodModal(){
  if(P.methodModal) return P.methodModal();
  const rows = [['Case library, duplicate, archive, import, export','Working'],['Evidence from pasted text, text files, CSV, JSON; SHA-256 per source','Working'],['Rule-based extraction plus your own regex rules','Working'],['Graph with source-linked relationships, status, path tracing, hypotheses','Working'],['Deductive rule engine, inductive statistics, competing-hypotheses matrix, Compare all','Working'],['Timeline with corrections; contradiction detection for addresses and dates','Working'],['Rule-based next steps, tasks, activity log, Markdown report','Working'],['Fetching web pages, PDF and image text extraction','Planned (needs a server or a local parser)'],['Language-model extraction with your own API key','Planned'],['Encrypted sharing, multi-investigator cases, public investigation lab','Planned'],['Bulk processing and public-data connectors','Planned']];
  modal(`<div class="head"><h2>How Vesica works</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <ol class="principles" style="padding:0;margin:0">
      <li><span><b>Evidence stays traceable.</b> Every entity, link and conclusion points back to the passage it came from, and each source is fingerprinted with SHA-256.</span></li>
      <li><span><b>Stated is not proven.</b> A relationship appears only where a source states it, and stays a source claim until you verify it. Two names in one sentence are not a connection.</span></li>
      <li><span><b>Contradictions stay visible.</b> Conflicting claims are surfaced side by side and stay open until you decide what they mean.</span></li>
      <li><span><b>Different methods answer different questions.</b> Deduction for what must follow, induction for what patterns show, abduction for what best explains. They aren't forced to agree.</span></li>
      <li><span><b>No invented certainty.</b> Deduction runs on a rule engine, frequencies come with intervals, and the leading hypothesis is labeled as not established.</span></li>
      <li><span><b>Your cases stay yours.</b> Everything runs and stays in this browser. Nothing is uploaded.</span></li>
    </ol>
    <h3 style="margin-top:8px">Implemented and planned</h3>
    <div class="tbl-wrap"><table class="status-list">${rows.map(([f,s])=>`<tr><td>${s==='Working'?'<span class="chip ok">working</span>':'<span class="chip">planned</span>'}</td><td>${esc(f)}${s!=='Working'?` <span class="faint">${esc(s.replace(/^Planned ?/,''))}</span>`:''}</td></tr>`).join('')}</table></div>
    <h3 style="margin-top:8px">Send feedback</h3>
    <div class="grid2"><label class="f"><span>Type</span><select id="fb-type"><option>Bug</option><option>Missing feature</option><option>Reasoning error</option><option>Usability problem</option><option>Workflow suggestion</option></select></label></div>
    <label class="f"><span>What happened or what you need</span><textarea id="fb-text" rows="4"></textarea></label>
    <div class="row"><button class="btn" data-act="copy-fb">Copy feedback</button><span class="faint" style="font-size:12px">This prototype has no server, so feedback is copied for you to send. Case contents are never included.</span></div>`);
}
function modal(html){ $('#modalroot').innerHTML = `<div class="scrim" data-act="scrim"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; }
function closeModal(){ $('#modalroot').innerHTML = ''; }

/* ---------- helpers for mutations ---------- */
function setPath(obj, path, val){ const ks = path.split('.'); let o = obj; ks.slice(0,-1).forEach(k=>{ o = o[k]; }); o[ks[ks.length-1]] = val; }
function nextCode(c){ return 'E' + (c.evidence.reduce((m,e)=>Math.max(m, parseInt(String(e.code).slice(1))||0), 0) + 1); }
function openACHfromContra(key){
  const c = cur(), a = A(); const ab = c.reasoning.abductive;
  let p = ab.problems.find(x=>x.contra===key);
  if(!p){
    const x = a.contradictions.find(y=>y.key===key); if(!x) return;
    const ex = EXPLAIN[x.attr] || EXPLAIN.default;
    const hyps = ex.map((n,i)=>({id:'h'+(i+1), name:n, test:''}));
    const evs = x.values.flatMap(v=>v.claims.map(cl=>({id:uid('x'), text:`${evCode(c,cl.ev)} gives ${v.display}`, ref:evCode(c,cl.ev)})));
    const ratings = {}; evs.forEach(e=>hyps.forEach(h=>ratings[h.id+'|'+e.id]='C'));
    p = {id:uid('p'), title:`${nameOf(a,x.subject)}: conflicting ${x.attr}`, observation:`Sources disagree on the ${x.attr} of ${nameOf(a,x.subject)}.`, contra:key, hypotheses:hyps, evidence:evs, ratings};
    ab.problems.push(p); touch(c, `Started hypothesis comparison: ${p.title}`);
  }
  ab.active = p.id; c.reasoning.mode = 'abductive'; ui.tab = 'reasoning'; save(); renderMain();
}

/* ---------- events ---------- */
document.addEventListener('click', async e=>{
  const b = e.target.closest('[data-act]'); if(!b) return;
  const act = b.dataset.act; const c = cur();
  if(act==='scrim'){ if(e.target===b) closeModal(); return; }
  switch(act){
    case 'toggle-rail': ui.rail = !ui.rail; renderRail(); break;
    case 'method': methodModal(); break;
    case 'close-modal': closeModal(); break;
    case 'tab': ui.tab = b.dataset.tab; ui.confirm = null; renderMain(); break;
    case 'open-case': store.activeId = b.dataset.id; if(P.onOpenCase) P.onOpenCase(b.dataset.id); ui.sel = null; ui.path = null; ui.rail = false; ui.confirm = null; save(); render(); break;
    case 'new-case': { const n = blankCase({title:'New investigation'}); n.log.push({t:n.created, msg:'Case created'}); if(P.on && !(await P.createCase(n))) break; store.cases.unshift(n); store.activeId = n.id; ui.tab = 'evidence'; ui.addOpen = true; ui.rail = false; save(); render(); setTimeout(()=>{ const t=$('#f-title'); if(t){ t.focus(); t.select(); } }, 30); break; }
    case 'dup-case': { const d = JSON.parse(JSON.stringify(c)); d.id = uid('case'); d.title = c.title + ' (copy)'; d.created = d.updated = new Date().toISOString(); d.log.unshift({t:d.created, msg:`Duplicated from "${c.title}"`}); if(P.on && !(await P.createCase(d))) break; store.cases.unshift(d); store.activeId = d.id; save(); render(); toast('Case duplicated'); break; }
    case 'arch-case': c.archived = !c.archived; touch(c, c.archived?'Case archived':'Case restored from archive'); render(); toast(c.archived?'Archived. Turn on "Show archived" to find it.':'Restored'); break;
    case 'del-case': ui.confirm = 'del-case'; renderMain(); break;
    case 'del-case-yes': if(P.on && !(await P.deleteCase(c))) break; store.cases = store.cases.filter(x=>x.id!==c.id); if(!store.cases.length){ const d = await buildDemo(); if(P.on) await P.createCase(d); store.cases.push(d); } store.activeId = (store.cases.find(x=>!x.archived)||store.cases[0]).id; ui.confirm = null; save(); render(); toast('Case deleted'); break;
    case 'confirm-no': ui.confirm = null; renderMain(); break;
    case 'restore-demo': { const d = await buildDemo(); if(P.on && !(await P.createCase(d))) break; store.cases.unshift(d); store.activeId = d.id; ui.tab = 'graph'; save(); render(); break; }
    case 'export': exportModal(); break;
    case 'import': importModal(); break;
    case 'copy-export': copyText($('#exout').value, b); break;
    case 'copy-report': copyText(buildReport(c), b); break;
    case 'copy-fb': { const t = `Vesica feedback · ${$('#fb-type').value}\n\n${$('#fb-text').value}`; copyText(t, b); break; }
    case 'do-import': {
      const err = $('#imp-err');
      try{
        const d = JSON.parse($('#imp-text').value); const ic = d.case || d;
        if(!ic || !Array.isArray(ic.evidence)) throw new Error('This is not a Vesica case export.');
        const n = Object.assign(blankCase(), ic, {id:uid('case'), updated:new Date().toISOString()});
        n.reasoning = Object.assign(blankCase().reasoning, ic.reasoning||{});
        n.log = [{t:n.updated, msg:'Imported from JSON'}, ...(ic.log||[])];
        if(P.on && !(await P.createCase(n))) break;
        store.cases.unshift(n); store.activeId = n.id; save(); closeModal(); render(); toast('Case imported');
      }catch(x){ err.textContent = x.message.includes('JSON') ? 'The text is not valid JSON. Paste the full export.' : x.message; }
      break;
    }
    case 'toggle-add': ui.addOpen = !ui.addOpen; renderView(); break;
    case 'save-ev': {
      const content = $('#ev-content').value; const err = $('#ev-err');
      if(!content.trim()){ err.textContent = 'Add some content first. Paste text or load a file.'; return; }
      const kind = $('#ev-kind').value;
      if(kind==='json'){ try{ JSON.parse(content); }catch(x){ err.textContent = 'The JSON could not be parsed. Check the brackets and quotes.'; return; } }
      const ev = {id:uid('ev'), code:nextCode(c), title:$('#ev-title').value.trim() || (content.trim().slice(0,60)+(content.length>60?'…':'')), kind, source:$('#ev-src').value.trim(), published:$('#ev-pub').value, collected:new Date().toISOString(), content, hash:await sha256(content), size:content.length};
      c.evidence.push(ev); ui.addOpen = false; ui.openEv = ev.id;
      touch(c, `Added ${ev.code}: ${ev.title}`); renderMain();
      const a = A(); const n = (a.evSents[ev.id]||[]).reduce((s,x)=>s+x.spans.length, 0);
      toast(isStructured(ev) ? `${ev.code} saved as structured data` : `${ev.code} saved · ${n} mentions extracted`);
      break;
    }
    case 'del-ev': ui.confirm = 'del-ev:'+b.dataset.id; ui.openEv = b.dataset.id; renderView(); break;
    case 'del-ev-yes': { const ev = evById(c, b.dataset.id); c.evidence = c.evidence.filter(x=>x.id!==b.dataset.id); ui.confirm = null; touch(c, `Removed ${ev.code}: ${ev.title}`); renderMain(); break; }
    case 'add-rule': {
      const name = $('#rule-name').value.trim(), pat = $('#rule-pat').value.trim(), err = $('#rule-err');
      if(!pat){ err.textContent = 'Enter a pattern.'; return; }
      try{ const re = new RegExp(pat,'g'); if(re.test('')) throw new Error('empty'); }catch(x){ err.textContent = x.message==='empty' ? 'That pattern matches empty text. Make it more specific.' : 'That is not a valid regular expression: '+x.message; return; }
      c.rules.push({id:uid('r'), name:name||'Custom', pattern:pat}); touch(c, `Added extraction rule "${name||pat}"`); renderMain(); break;
    }
    case 'del-rule': c.rules = c.rules.filter(r=>r.id!==b.dataset.id); touch(c, 'Removed an extraction rule'); renderMain(); break;
    case 'sel-ent': ui.sel = {type:'node', key:b.dataset.k}; ui.path = null; if(ui.tab!=='graph'){ ui.tab = 'graph'; ui.listView = false; if(!ui.gTypes.has(b.dataset.k.split(':')[0]) && GRAPH_TYPES.includes(b.dataset.k.split(':')[0])) ui.gTypes.add(b.dataset.k.split(':')[0]); renderMain(); } else if(ui.listView){ ui.listView = false; renderView(); } else refreshInspector(); break;
    case 'sel-edge': ui.sel = {type:'edge', key:b.dataset.k}; ui.path = null; refreshInspector(); break;
    case 'gtype': { const t = b.dataset.t; ui.gTypes.has(t) ? ui.gTypes.delete(t) : ui.gTypes.add(t); renderView(); break; }
    case 'gfit': if(cy) cy.animate({fit:{padding:34}}, {duration:reduced?0:400}); break;
    case 'glist': ui.listView = !ui.listView; renderView(); break;
    case 'gpng': if(cy){ const url = cy.png({full:true, scale:2, bg:'#070a0b'}); const l = document.createElement('a'); l.href = url; l.download = `${c.title.replace(/[^\w\- ]+/g,'').trim()||'graph'}.png`; document.body.appendChild(l); l.click(); l.remove(); } break;
    case 'print-report': window.print(); break;
    case 'find-path': ui.path = findPath(b.dataset.k, $('#path-to').value); refreshInspector(); break;
    case 'clear-path': ui.path = null; refreshInspector(); break;
    case 'path-task': { const a = A(); const p = ui.path; c.tasks.unshift({id:uid('t'), text:`Examine the chain ${p.nodes.map(k=>nameOf(a,k)).join(' → ')}`, done:false, created:new Date().toISOString()}); touch(c, 'Added a task from a traced path'); toast('Task added'); break; }
    case 'add-hyp': { const label = $('#hyp-label').value.trim() || 'possibly linked to'; const to = $('#hyp-to').value; c.manualEdges.push({id:uid('hyp'), from:b.dataset.k, to, label, note:'Proposed by the analyst. Needs a source.'}); touch(c, `Proposed hypothesis: ${nameOf(A(),b.dataset.k)} ${label} ${nameOf(A(),to)}`); stashPos(); renderView(); break; }
    case 'del-hyp': c.manualEdges = c.manualEdges.filter(m=>m.id!==b.dataset.id); ui.sel = null; touch(c, 'Removed a hypothesis link'); stashPos(); renderView(); break;
    case 'ent-task': { const n = nameOf(A(), b.dataset.k); c.tasks.unshift({id:uid('t'), text:`Corroborate ${n} with an independent source`, done:false, created:new Date().toISOString()}); touch(c, `Added task for ${n}`); toast('Task added'); break; }
    case 'tl-ex': { const o = c.dateOverrides[b.dataset.k] = c.dateOverrides[b.dataset.k] || {}; o.excluded = !o.excluded; touch(c); renderView(); break; }
    case 'contra-ach': openACHfromContra(b.dataset.k); break;
    case 'mode': c.reasoning.mode = b.dataset.m; save(); renderView(); break;
    case 'ded-goal': c.reasoning.deductive.goal = b.dataset.g; save(); renderView(); break;
    case 'ach-rate': { const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; const k = b.dataset.h+'|'+b.dataset.e; const cycle = {C:'I', I:'N', N:'C'}; p.ratings[k] = cycle[p.ratings[k]||'N']; save(); $('#achbody').innerHTML = achRows(p, ab.problems.indexOf(p)); renderReasonOut(); break; }
    case 'ach-addh': { const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; p.hypotheses.push({id:uid('h'), name:'New hypothesis', test:''}); touch(c); renderView(); break; }
    case 'ach-delh': { const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; p.hypotheses.splice(+b.dataset.i,1); touch(c); renderView(); break; }
    case 'ach-adde': { const t = $('#ach-evtext').value.trim(); if(!t) return; const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; p.evidence.push({id:uid('x'), text:t, ref:$('#ach-evref').value}); touch(c); renderView(); break; }
    case 'ach-dele': { const ab = c.reasoning.abductive; const p = ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; p.evidence.splice(+b.dataset.i,1); touch(c); renderView(); break; }
    case 'ach-new': { const ab = c.reasoning.abductive; const p = {id:uid('p'), title:'New explanation problem', observation:'', hypotheses:[{id:'h1',name:'Hypothesis A',test:''},{id:'h2',name:'Hypothesis B',test:''}], evidence:[], ratings:{}}; ab.problems.push(p); ab.active = p.id; touch(c, 'Started a new explanation problem'); renderView(); break; }
    case 'add-task': { const i = $('#task-new'); if(!i.value.trim()) return; c.tasks.unshift({id:uid('t'), text:i.value.trim(), done:false, created:new Date().toISOString()}); touch(c, `Added task: ${i.value.trim()}`); renderMain(); setTimeout(()=>{ const n=$('#task-new'); if(n) n.focus(); },10); break; }
    case 'del-task': c.tasks = c.tasks.filter(t=>t.id!==b.dataset.id); touch(c); renderMain(); break;
    case 'sugg-ok': c.tasks.unshift({id:uid('t'), text:b.dataset.t, done:false, sugg:b.dataset.k, created:new Date().toISOString()}); touch(c, `Accepted suggestion: ${b.dataset.t}`); renderMain(); break;
    case 'sugg-no': c.dismissed.push(b.dataset.k); touch(c, 'Dismissed a suggestion'); renderMain(); break;
    default: if(P.click) await P.click(act, b, e);
  }
});
document.addEventListener('input', e=>{
  const t = e.target; const c = cur();
  if(t.id==='caseq'){ ui.q = t.value; const pos = t.selectionStart; renderRail(); const n = $('#caseq'); n.focus(); n.setSelectionRange(pos,pos); return; }
  if(t.id==='f-title'){ c.title = t.value; c.updated = new Date().toISOString(); save(); clearTimeout(window._rt); window._rt = setTimeout(renderRail, 400); return; }
  if(t.id==='f-desc'){ c.description = t.value; save(); return; }
  if(t.id==='f-q'){ c.questions = t.value.split('\n').map(s=>s.trim()).filter(Boolean); save(); return; }
  if(t.id==='f-tags'){ c.tags = t.value.split(',').map(s=>s.trim()).filter(Boolean); save(); return; }
  if(t.id==='gq' && cy){ const q = t.value.trim().toLowerCase(); cy.elements().removeClass('dim hl'); if(q){ const hit = cy.nodes().filter(n=>n.data('label').toLowerCase().includes(q)); cy.elements().addClass('dim'); hit.removeClass('dim').addClass('hl'); } return; }
  if(t.dataset.contranote){ const k = t.dataset.contranote; c.contraState[k] = Object.assign({status:'open'}, c.contraState[k], {note:t.value}); save(); return; }
  if(t.dataset.bind && t.tagName!=='SELECT'){ setPath(c, t.dataset.bind, t.value); save(); if(t.dataset.re==='out'){ renderReasonOut(); if(c.reasoning.mode==='abductive'){ const ab=c.reasoning.abductive; const p=ab.problems.find(x=>x.id===ab.active)||ab.problems[0]; const body=$('#achbody'); if(body&&p) body.innerHTML = achRows(p, ab.problems.indexOf(p)); } } return; }
});
document.addEventListener('change', async e=>{
  const t = e.target; const c = cur();
  if(t.id==='showarch'){ ui.showArchived = t.checked; renderRail(); return; }
  if(t.id==='f-status'){ c.status = t.value; touch(c, `Status set to ${t.value}`); renderRail(); return; }
  if(t.id==='glayout'){ ui.layout = t.value; if(cy){ cy.layout(layoutOpts(true)).run(); setTimeout(stashPos, 1000); } return; }
  if(t.id==='gco'){ ui.showCo = t.checked; stashPos(); renderView(); return; }
  if(t.id==='exfmt'){ ui.exportFmt = t.value; exportModal(); return; }
  if(t.dataset.evpub){ const ev = evById(c, t.dataset.evpub); ev.published = t.value; touch(c, `Set publication date of ${ev.code}`); return; }
  if(t.dataset.entst){ c.entityStatus[t.dataset.entst] = t.value; touch(c, `Marked ${nameOf(A(),t.dataset.entst)} as ${t.value}`); if(cy){ cy.getElementById(t.dataset.entst).data('st', t.value); } refreshInspector(); return; }
  if(t.dataset.edgest){ c.edgeStatus[t.dataset.edgest] = t.value; const a = A(); const ed = a.edges.get(t.dataset.edgest); touch(c, `Marked "${nameOf(a,ed.from)} ${ed.label} ${nameOf(a,ed.to)}" as ${t.value}`); if(cy){ cy.getElementById(t.dataset.edgest).data('st', t.value); } refreshInspector(); return; }
  if(t.dataset.contrast){ const k = t.dataset.contrast; c.contraState[k] = Object.assign({note:''}, c.contraState[k], {status:t.value}); touch(c, `Contradiction marked ${t.value}`); renderMain(); return; }
  if(t.dataset.dateov){ const k = t.dataset.dateov; const o = c.dateOverrides[k] = c.dateOverrides[k] || {}; o.date = t.value || undefined; touch(c, 'Corrected a timeline date'); renderView(); return; }
  if(t.dataset.tlk){ ui.tl[t.dataset.tlk] = t.checked; renderView(); return; }
  if(t.dataset.task){ const tk = c.tasks.find(x=>x.id===t.dataset.task); tk.done = t.checked; touch(c, `${t.checked?'Completed':'Reopened'} task: ${tk.text}`); renderView(); return; }
  if(t.dataset.bindcheck){ setPath(c, t.dataset.bindcheck, t.checked); save(); renderReasonOut(); return; }
  if(t.dataset.bind && t.tagName==='SELECT'){ setPath(c, t.dataset.bind, t.value); if(t.dataset.bind==='reasoning.inductive.col'){ c.reasoning.inductive.val=''; } if(t.dataset.bind==='reasoning.inductive.evId'){ c.reasoning.inductive.col=''; c.reasoning.inductive.val=''; c.reasoning.inductive.split=''; } save(); if(t.dataset.re==='view') renderView(); else renderReasonOut(); return; }
  if(t.id==='ev-file' && t.files[0]){
    const f = t.files[0]; const msg = $('#ev-filemsg');
    if(/\.pdf$/i.test(f.name)){ msg.textContent = 'PDF text extraction is not in this prototype yet. Copy the text from the PDF and paste it here.'; msg.style.color = 'var(--warn)'; t.value=''; return; }
    if(f.size > 2e6){ msg.textContent = 'That file is over 2 MB. Split it or paste the relevant part.'; msg.style.color = 'var(--warn)'; return; }
    let txt = await f.text();
    if(/\.html?$/i.test(f.name)){ const d = new DOMParser().parseFromString(txt, 'text/html'); d.querySelectorAll('script,style,noscript').forEach(x=>x.remove()); txt = (d.body?d.body.textContent:'').replace(/\n\s*\n+/g,'\n\n').trim(); }
    $('#ev-content').value = txt;
    if(!$('#ev-src').value) $('#ev-src').value = f.name;
    if(!$('#ev-title').value) $('#ev-title').value = f.name.replace(/\.[^.]+$/,'');
    if(/\.csv$/i.test(f.name)) $('#ev-kind').value = 'csv';
    if(/\.json$/i.test(f.name)) $('#ev-kind').value = 'json';
    msg.textContent = `Loaded ${f.name} (${txt.length.toLocaleString()} characters).`; msg.style.color = '';
    return;
  }
  if(t.id==='imp-file' && t.files[0]){ $('#imp-text').value = await t.files[0].text(); return; }
  if(P.change) await P.change(t);
});
document.addEventListener('keydown', e=>{
  if(e.key==='Escape' && $('#modalroot').innerHTML) closeModal();
  if(e.key==='Enter' && e.target.id==='task-new'){ e.preventDefault(); $('[data-act="add-task"]').click(); }
});
window.addEventListener('resize', ()=>{ if(cy) cy.resize(); });

/* ---------- boot ---------- */
function normalizeCase(c){ const b = blankCase(); Object.keys(b).forEach(k=>{ if(c[k]===undefined) c[k] = b[k]; }); return c; }
async function localBoot(){
  const s = load();
  if(s && s.cases.length){ store = s; store.cases.forEach(normalizeCase); }
  else { const d = await buildDemo(); store = {cases:[d], activeId:d.id}; ui.tab = 'graph'; save(); }
  const st = $('#savestate'); if(st && !st.textContent) st.textContent = 'Saved in this browser';
  render();
}
window.addEventListener('DOMContentLoaded', ()=>{ (P.boot || localBoot)(); });
