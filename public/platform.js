/* ===== Vesica platform layer =====
   Activates when the page is served by the Vesica server. Adds accounts, server storage with
   optimistic concurrency, live updates, ingestion (URL, PDF, images, bulk files), BYO-key AI extraction,
   public-data connectors, case members, encrypted share links, the public lab, discussions,
   contributor profiles and the development space. Without a server it does nothing and the
   workspace runs locally. */
(function(){
const P = window.P;
const S = { user:null, config:null, versions:{}, roles:{}, owners:{}, dirty:new Set(), flushT:null, es:null, esCase:null, counts:{}, countsScope:null, ai:null, view:null, page:'workspace', arg:null, conflictOpen:false };
P.S = S;

/* ---------- network ---------- */
async function api(path, {method='GET', body, form} = {}){
  const headers = {'x-vesica':'1'};
  if(body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch('/api'+path, {method, headers, body: form || (body!==undefined ? JSON.stringify(body) : undefined), credentials:'same-origin'});
  let j = null; try{ j = await r.json(); }catch(e){ /* empty body */ }
  if(!r.ok){ const err = new Error((j && j.error) || `Request failed (${r.status})`); err.status = r.status; err.data = j; throw err; }
  return j;
}
P.api = api;
const b64 = u8 => { let s=''; for(let i=0;i<u8.length;i+=0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i+0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), ch=>ch.charCodeAt(0));
const b64url = u8 => b64(u8).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64url = s => unb64(s.replace(/-/g,'+').replace(/_/g,'/') + '==='.slice((s.length+3)%4));
const setSave = (txt, err) => { const el = $('#savestate'); if(el){ el.textContent = txt; el.classList.toggle('err', !!err); } };
const canEdit = c => !P.isTransient() && S.user && c && S.roles[c.id] !== 'viewer';
const scopeFor = c => S.page==='challenge' && S.view ? 'challenge:'+S.arg : (S.page==='workspace' && c ? 'case:'+c.id : null);

/* ---------- boot & routing ---------- */
P.boot = async function(){
  let sess = null;
  try{ sess = await api('/session'); }catch(e){ sess = null; }
  if(!sess || !sess.config) return localBoot();
  P.on = true; S.config = sess.config; S.user = sess.user;
  $('#nav').hidden = false;
  setSave(S.user ? 'Saved to server' : '');
  window.addEventListener('popstate', route);
  if(S.user) await loadCases();
  route();
};
async function loadCases(){
  const list = await api('/cases');
  store = {cases:[], activeId:null};
  list.forEach(x=>{ S.versions[x.doc.id] = x.version; S.roles[x.doc.id] = x.role; S.owners[x.doc.id] = x.owner; store.cases.push(normalizeCase(x.doc)); });
  if(!store.cases.length){ const d = await buildDemo(); if(await P.createCase(d)){ store.cases.push(d); ui.tab = 'graph'; } }
  let pref = null; try{ pref = localStorage.getItem('vesica.active.'+S.user.username); }catch(e){}
  store.activeId = store.cases.some(c=>c.id===pref) ? pref : (store.cases[0]||{}).id;
  S.ai = await api('/me/ai').catch(()=>null);
  ver++;
}
function parsePath(){
  const p = location.pathname;
  if(p==='/lab') return ['lab'];
  if(p.startsWith('/lab/')) return ['challenge', p.slice(5)];
  if(p==='/dev') return ['dev'];
  if(p.startsWith('/u/')) return ['profile', decodeURIComponent(p.slice(3))];
  if(p.startsWith('/s/')) return ['share', p.slice(3)];
  return ['workspace'];
}
async function route(){
  closeModal();
  const [page, arg] = parsePath();
  if(cy && page!=='workspace'){ cy.destroy(); cy = null; }
  S.page = page; S.arg = arg; S.view = null; ui.sel = null; ui.path = null; ver++;
  if(page==='challenge') loadChallenge(arg);
  if(page==='share') loadShare(arg);
  if(page==='workspace' && S.user && cur()){ openEvents(cur().id); loadCounts('case:'+cur().id); }
  render();
  window.scrollTo(0,0);
}
function go(path){ if(location.pathname + location.hash !== path) history.pushState({}, '', path); route(); }
P.go = go;
document.addEventListener('click', e=>{
  const a = e.target.closest('a[data-nav]');
  if(!a || !P.on || e.metaKey || e.ctrlKey || e.shiftKey || e.button!==0) return;
  e.preventDefault(); go(a.getAttribute('data-nav'));
});

P.isTransient = () => !!(S.view && (S.page==='challenge' || S.page==='share'));
P.view = () => P.isTransient() ? S.view.doc : null;

P.render = function(){
  if(!P.on) return false;
  renderChrome();
  $('#shell').classList.toggle('wide', S.page!=='workspace');
  $('#railbtn').hidden = S.page!=='workspace' || !S.user;
  if(S.page==='workspace'){
    if(!S.user){ renderAuth(); return true; }
    if(!store.cases.length){ $('#main').innerHTML = '<div class="empty">No cases yet.</div>'; renderRail(); return true; }
    return false;
  }
  if(S.page==='challenge' || S.page==='share'){
    if(!S.view){ $('#main').innerHTML = `<div class="page"><p class="muted">${S.loadError ? esc(S.loadError) : 'Loading…'}</p></div>`; return true; }
    renderMain(); return true;
  }
  if(S.page==='lab'){ renderLab(); return true; }
  if(S.page==='dev'){ renderDev(); return true; }
  if(S.page==='profile'){ renderProfile(); return true; }
  return false;
};
function renderChrome(){
  $$('#nav a').forEach(a=>{ const n = a.getAttribute('data-nav'); a.classList.toggle('on', n==='/' ? S.page==='workspace' : (S.page==='challenge' ? n==='/lab' : location.pathname.startsWith(n))); });
  $('#acct').innerHTML = S.user
    ? `<button class="btn ghost acct" data-act="account" aria-label="Account"><span class="avatar">${esc(S.user.displayName[0]||'?').toUpperCase()}</span><span class="mono" style="font-size:12px">${esc(S.user.username)}</span></button>`
    : `<a class="btn sm" href="/" data-nav="/">Sign in</a>`;
}

/* ---------- authentication ---------- */
function renderAuth(mode){
  const setup = S.config.needsSetup;
  mode = mode || S.authMode || (setup ? 'register' : 'login');
  S.authMode = mode;
  $('#shell').classList.add('wide');
  $('#main').innerHTML = `<div class="auth"><div class="authcard panel" style="padding:34px">
    <svg class="seal" width="55" height="34" viewBox="0 0 34 22" aria-hidden="true"><circle cx="12" cy="11" r="9.5" fill="none" stroke="var(--silver)" stroke-width="1"/><circle cx="22" cy="11" r="9.5" fill="none" stroke="var(--silver)" stroke-width="1"/><path d="M17 2.9 A9.5 9.5 0 0 1 17 19.1 A9.5 9.5 0 0 1 17 2.9Z" fill="var(--teal)" opacity=".85"/></svg>
    <h1>${setup ? 'Set up Vesica' : mode==='login' ? 'Sign in' : 'Create an account'}</h1>
    <p class="muted">${setup ? 'Create the administrator account for this server. Your cases are private until you choose to share them.' : mode==='login' ? 'Investigate the evidence. Connect the dots. Challenge your conclusions.' : 'Accounts are free. Cases you create are private by default.'}</p>
    <form id="authform" class="sect" style="gap:13px" novalidate>
      <label class="f"><span>Username</span><input type="text" id="au-user" autocomplete="username" required minlength="3" maxlength="32"></label>
      ${mode==='register' ? '<label class="f"><span>Display name (optional)</span><input type="text" id="au-name" autocomplete="name" maxlength="80"></label>' : ''}
      <label class="f"><span>Password${mode==='register' ? ', at least 10 characters' : ''}</span><input type="password" id="au-pw" autocomplete="${mode==='register'?'new-password':'current-password'}" required></label>
      <button class="btn primary" type="submit" style="justify-content:center">${setup ? 'Create administrator account' : mode==='login' ? 'Sign in' : 'Create account'}</button>
      <p id="au-err" role="alert" style="color:var(--bad);font-size:13px"></p>
    </form>
    ${!setup && S.config.allowRegistration ? `<button class="btn ghost" data-act="auth-toggle">${mode==='login' ? 'New here? Create an account' : 'Have an account? Sign in'}</button>` : ''}
    <p class="faint" style="font-size:12.5px">You can browse the <a href="/lab" data-nav="/lab">public lab</a> and the <a href="/dev" data-nav="/dev">development space</a> without an account.</p>
  </div></div>`;
  setTimeout(()=>{ const u = $('#au-user'); if(u) u.focus(); }, 20);
}
document.addEventListener('submit', async e=>{
  if(e.target.id !== 'authform') return;
  e.preventDefault();
  const err = $('#au-err'); err.textContent = '';
  const mode = S.config.needsSetup ? 'register' : S.authMode;
  const body = {username:$('#au-user').value.trim(), password:$('#au-pw').value};
  if(mode==='register' && $('#au-name') && $('#au-name').value.trim()) body.displayName = $('#au-name').value.trim();
  try{
    const r = await api('/auth/'+(mode==='register'?'register':'login'), {method:'POST', body});
    S.user = r.user; S.config.needsSetup = false;
    await loadCases(); setSave('Saved to server'); route();
  }catch(x){ err.textContent = x.message; }
});

/* ---------- storage with optimistic concurrency ---------- */
P.save = function(){
  const c = cur(); if(!c || !S.user) return;
  if(S.roles[c.id]==='viewer'){ setSave('View only: changes are not saved', true); return; }
  S.dirty.add(c.id); setSave('Saving…');
  clearTimeout(S.flushT); S.flushT = setTimeout(flush, 700);
};
async function flush(){
  for(const id of [...S.dirty]){
    const c = store.cases.find(x=>x.id===id);
    S.dirty.delete(id);
    if(!c) continue;
    try{
      const r = await api('/cases/'+id, {method:'PUT', body:{doc:c, version:S.versions[id]}});
      S.versions[id] = r.version; setSave('Saved to server');
    }catch(e){
      if(e.status===409 && e.data && e.data.current) conflictModal(c, e.data.current);
      else if(e.status===403){ setSave(e.message, true); }
      else { S.dirty.add(id); setSave('Not saved: '+e.message+'. Retrying…', true); clearTimeout(S.flushT); S.flushT = setTimeout(flush, 5000); }
    }
  }
}
window.addEventListener('beforeunload', e=>{ if(P.on && S.dirty.size){ e.preventDefault(); e.returnValue = ''; } });
function conflictModal(c, current){
  S.conflict = {id:c.id, current};
  modal(`<div class="head"><h2>Someone else changed this case</h2></div>
    <p>${esc(current.updatedBy||'Another collaborator')} saved a newer version of <b>${esc(c.title)}</b> while you were editing.</p>
    <p class="muted" style="font-size:13px">Load theirs to continue from their version; your most recent unsaved edits will be dropped. Keep yours to overwrite their changes with your copy.</p>
    <div class="row"><button class="btn primary" data-act="conflict-theirs">Load their version</button><button class="btn" data-act="conflict-mine">Keep mine and overwrite</button></div>`);
}
P.createCase = async function(doc){
  try{
    await api('/cases', {method:'POST', body:{doc}});
    S.versions[doc.id] = 1; S.roles[doc.id] = 'owner'; S.owners[doc.id] = S.user.username;
    setTimeout(()=>P.onOpenCase(doc.id), 0);
    return true;
  }catch(e){ toast(e.message); return false; }
};
P.deleteCase = async function(c){
  try{ await api('/cases/'+c.id, {method:'DELETE'}); delete S.versions[c.id]; return true; }
  catch(e){ toast(e.message); ui.confirm = null; renderMain(); return false; }
};
P.onOpenCase = function(id){
  try{ localStorage.setItem('vesica.active.'+S.user.username, id); }catch(e){}
  openEvents(id); loadCounts('case:'+id);
};

/* ---------- live updates ---------- */
function openEvents(id){
  if(!P.on || !S.user || !id || S.esCase===id) return;
  if(S.es){ S.es.close(); S.es = null; }
  S.esCase = id;
  const es = new EventSource('/api/cases/'+encodeURIComponent(id)+'/events');
  S.es = es;
  es.onmessage = async ev=>{
    let m; try{ m = JSON.parse(ev.data); }catch(e){ return; }
    if(m.type==='updated' && m.by!==S.user.username && m.version > (S.versions[id]||0)){
      if(S.dirty.has(id)){ toast(`${m.by} saved changes. You'll choose how to merge when your edits save.`); return; }
      try{
        const r = await api('/cases/'+id);
        const i = store.cases.findIndex(c=>c.id===id);
        if(i>=0){ store.cases[i] = normalizeCase(r.doc); S.versions[id] = r.version; ver++; if(S.page==='workspace' && cur().id===id){ if(cy) stashPos(); renderRail(); renderMain(); } toast(`Updated by ${m.by}`); }
      }catch(e){ /* ignore */ }
    }
    if(m.type==='comment'){ await loadCounts('case:'+id); if(m.by!==S.user.username) toast(`${m.by} commented`); }
    if(m.type==='deleted' && m.by!==S.user.username){ store.cases = store.cases.filter(c=>c.id!==id); toast(`${m.by} deleted this case`); S.esCase = null; es.close(); if(store.cases.length) store.activeId = store.cases[0].id; render(); }
  };
}

/* ---------- discussions ---------- */
async function loadCounts(scope){
  if(!scope) return;
  try{ S.counts = await api('/comments/counts?scope='+encodeURIComponent(scope)); S.countsScope = scope; }catch(e){ S.counts = {}; }
  $$('[data-act="discuss"]').forEach(b=>{ const n = S.counts[b.dataset.anchor]||0; b.querySelector('.n').textContent = n ? ` (${n})` : ''; });
}
P.discussBtn = function(anchor, title){
  const scope = scopeFor(cur());
  if(!P.on || !scope) return '';
  const n = S.countsScope===scope ? (S.counts[anchor]||0) : 0;
  return `<button class="btn sm ghost" data-act="discuss" data-anchor="${esc(anchor)}" data-title="${esc(title||'')}">Discuss<span class="n">${n?` (${n})`:''}</span></button>`;
};
async function discussModal(anchor, title, replyTo){
  const scope = scopeFor(cur()); if(!scope) return;
  let items = [];
  try{ items = await api(`/comments?scope=${encodeURIComponent(scope)}&anchor=${encodeURIComponent(anchor)}`); }
  catch(e){ toast(e.message); return; }
  const roots = items.filter(x=>!x.parentId), kids = id => items.filter(x=>x.parentId===id);
  const one = (x, reply) => `<div class="cmt ${reply?'reply':''}"><span class="by"><a href="/u/${esc(x.author.username)}" data-nav="/u/${esc(x.author.username)}">${esc(x.author.displayName)}</a> · ${fmtTime(x.created)}</span>
    <p>${x.deleted ? '<span class="faint">Deleted</span>' : esc(x.body)}</p>
    <div class="row">${S.user && !x.deleted && !reply ? `<button class="btn sm ghost" data-act="reply" data-id="${x.id}" data-anchor="${esc(anchor)}" data-title="${esc(title)}">Reply</button>` : ''}${x.mine && !x.deleted ? `<button class="btn sm ghost faintbtn" data-act="del-comment" data-id="${x.id}" data-anchor="${esc(anchor)}" data-title="${esc(title)}">Delete</button>` : ''}</div></div>`;
  modal(`<div class="head"><div><p class="eyebrow">Discussion · ${scope.startsWith('challenge')?'public':'case members only'}</p><h2>${esc(title||'General')}</h2></div><button class="btn ghost" data-act="close-modal">Close</button></div>
    <div class="thread">${roots.map(x=>one(x)+kids(x.id).map(k=>one(k,true)).join('')).join('') || '<p class="muted">No comments yet. Discuss the evidence, the reasoning or what to check next.</p>'}</div>
    ${S.user ? `<label class="f"><span>${replyTo ? 'Your reply' : 'Add a comment'}</span><textarea id="cm-body" rows="3" maxlength="5000"></textarea></label>
      <div class="row"><button class="btn primary" data-act="post-comment" data-anchor="${esc(anchor)}" data-title="${esc(title)}" data-parent="${esc(replyTo||'')}">${replyTo ? 'Post reply' : 'Post'}</button>${replyTo ? `<button class="btn ghost" data-act="discuss" data-anchor="${esc(anchor)}" data-title="${esc(title)}">Cancel reply</button>` : ''}</div>`
      : '<p class="muted"><a href="/" data-nav="/">Sign in</a> to join the discussion.</p>'}`);
  if(replyTo) setTimeout(()=>$('#cm-body') && $('#cm-body').focus(), 20);
}

/* ---------- case header, banners, sharing ---------- */
P.banner = function(c){
  if(!P.on) return '';
  if(S.page==='challenge' && S.view){
    const m = S.view.meta;
    return `<div class="banner"><span>Public challenge by <a href="/u/${esc(m.author.username)}" data-nav="/u/${esc(m.author.username)}">${esc(m.author.displayName)}</a> · published ${fmtDate(m.published)}${m.updated!==m.published?` · updated ${fmtDate(m.updated)}`:''}. Explore and apply your own reasoning here; nothing you change is saved.</span><span class="row">${S.user?'<button class="btn sm primary" data-act="fork">Fork into my workspace</button>':'<a class="btn sm" href="/" data-nav="/">Sign in to fork</a>'}${P.discussBtn('', 'General discussion')}</span></div>${m.summary?`<p class="muted" style="max-width:72ch">${esc(m.summary)}</p>`:''}`;
  }
  if(S.page==='share' && S.view) return `<div class="banner"><span>Opened from an end-to-end encrypted link. The key lives only in the link, so the server never saw this content. The link expires ${fmtDate(S.view.expires)}.</span>${S.user?'<button class="btn sm primary" data-act="import-share">Import into my workspace</button>':'<a class="btn sm" href="/" data-nav="/">Sign in to import</a>'}</div>`;
  const role = S.roles[c.id];
  if(role==='viewer') return `<div class="banner warn">View only. Shared with you by ${esc(S.owners[c.id]||'the owner')}. Changes you make here are not saved.</div>`;
  if(role==='editor') return `<div class="banner">Shared with you by ${esc(S.owners[c.id]||'the owner')}. Edits sync to everyone with access.</div>`;
  return '';
};
P.caseActions = function(c){
  if(!P.on || P.isTransient()) return '';
  const role = S.roles[c.id];
  return `${role!=='viewer'?'<button class="btn sm" data-act="share-case">Share</button>':''}${P.discussBtn('', 'Case discussion')}`;
};
async function shareModal(){
  const c = cur(); const owner = S.roles[c.id]==='owner';
  let members = [], pub = null;
  try{ [members, pub] = await Promise.all([api(`/cases/${c.id}/members`), api(`/cases/${c.id}/publish`)]); }catch(e){ toast(e.message); return; }
  modal(`<div class="head"><h2>Share “${esc(c.title)}”</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <section class="sect" style="gap:8px"><h3>People on this server</h3>
      <div>${members.map(m=>`<div class="linkrow"><span><a href="/u/${esc(m.username)}" data-nav="/u/${esc(m.username)}">${esc(m.displayName)}</a> <span class="faint mono">@${esc(m.username)}</span></span><span class="row">${chip(m.role)}${owner && m.role!=='owner'?`<button class="btn sm ghost faintbtn" data-act="member-del" data-u="${esc(m.username)}">Remove</button>`:''}${!owner && m.username===S.user.username?`<button class="btn sm ghost faintbtn" data-act="member-del" data-u="${esc(m.username)}">Leave</button>`:''}</span></div>`).join('')}</div>
      ${owner?`<div class="row"><input type="text" id="mb-user" placeholder="Username" style="flex:1 1 160px"><select id="mb-role"><option value="editor">Can edit</option><option value="viewer">Can view</option></select><button class="btn" data-act="member-add">Add</button></div><p id="mb-err" style="color:var(--bad);font-size:12.5px"></p>`:''}
    </section>
    <section class="sect" style="gap:8px"><h3>Encrypted link</h3>
      <p class="muted" style="font-size:13px">Encrypts a copy of the case in your browser. The key is placed after the # in the link, which browsers never send to the server, so only people with the full link can open it.</p>
      <div class="row"><select id="sh-days" aria-label="Expires after"><option value="1">Expires in 1 day</option><option value="7">7 days</option><option value="14" selected>14 days</option><option value="30">30 days</option><option value="90">90 days</option></select><button class="btn" data-act="share-link">Create encrypted link</button></div>
      <div id="sh-out"></div>
    </section>
    ${owner?`<section class="sect" style="gap:8px"><h3>Public investigation lab</h3>
      ${pub?`<p class="banner">Published as <a href="/lab/${esc(pub.id)}" data-nav="/lab/${esc(pub.id)}">${esc(pub.title)}</a> on ${fmtDate(pub.published)}${pub.updated!==pub.published?`, last updated ${fmtDate(pub.updated)}`:''}. The lab shows the snapshot, not your live case.</p>`:'<p class="muted" style="font-size:13px">Publish a snapshot so others can explore it, apply their own reasoning, discuss it and fork it. Your activity log is never published.</p>'}
      <label class="f"><span>Title</span><input type="text" id="pb-title" value="${esc(pub?pub.title:c.title)}" maxlength="200"></label>
      <label class="f"><span>Summary for readers</span><textarea id="pb-sum" rows="2" maxlength="2000">${esc(pub?pub.summary:c.description)}</textarea></label>
      <label class="row" style="font-size:13px"><input type="checkbox" id="pb-tasks"> Include open tasks</label>
      <label class="row" style="font-size:13px;align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" id="pb-c1" style="margin-top:3px"> <span>The material is fictional, used with consent, or appropriately licensed public-interest material, and it does not expose private individuals.</span></label>
      <label class="row" style="font-size:13px;align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" id="pb-c2" style="margin-top:3px"> <span>I understand this publishes all evidence text, entities and reasoning in this case to anyone who can reach this server.</span></label>
      <div class="row"><button class="btn primary" data-act="publish">${pub?'Update published snapshot':'Publish to the lab'}</button>${pub?'<button class="btn ghost danger" data-act="unpublish">Unpublish</button>':''}<span id="pb-err" style="color:var(--bad);font-size:12.5px"></span></div>
    </section>`:''}`);
}

/* ---------- evidence: ingestion, originals, AI, archive check ---------- */
P.ingestForm = function(c){
  if(!P.on || !canEdit(c)) return '';
  return `<div class="panel addform">
    <p class="eyebrow">Fetch a public web page</p>
    <div class="row"><input type="url" id="ev-url" placeholder="https://…" style="flex:1 1 240px" aria-label="Page URL"><button class="btn primary" data-act="ingest-url">Fetch and archive</button></div>
    <p class="faint" style="font-size:12px">Fetches public http(s) pages only, honors robots.txt, refuses private and internal network addresses, and ${S.config.archiveOriginals?'keeps the original bytes with their hash':'keeps the extracted text and its hash'}.</p>
    <p class="eyebrow">Upload files</p>
    <div class="row"><label class="btn" style="cursor:pointer">Choose files<input type="file" id="ev-files" multiple accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.txt,.md,.csv,.json,.html,.htm,.xml" hidden></label><span class="faint" style="font-size:12px">PDF, images (EXIF${S.config.ocr?' and OCR':''}), HTML, text, CSV and JSON. Up to 25 files at once.</span></div>
    <div id="ingest-status" class="sect" style="gap:5px"></div>
  </div>`;
};
async function addEvidence(c, ev){
  ev.code = nextCode(c);
  c.evidence.push(ev);
  touch(c, `Added ${ev.code}: ${ev.title}`);
}
P.evExtras = function(c, e){
  if(!P.on) return '';
  const btns = [];
  if(e.blobId && !P.isTransient()) btns.push(`<a class="btn sm" href="/api/blobs/${esc(e.blobId)}" download>Download original</a>`);
  if(/^https?:\/\//i.test(e.source||'') && S.user && !P.isTransient()) btns.push(`<button class="btn sm" data-act="connector" data-c="wayback" data-in="${esc(e.source)}">Check Internet Archive</button>`);
  if(canEdit(c) && isTextual(e)){
    if(ui.aiConfirm===e.id){
      const ai = S.ai && S.ai.configured ? S.ai : null;
      const parts = Math.min(8, Math.ceil(e.content.length/12000));
      return `<div class="row">${btns.join('')}</div><div class="inline-confirm">${ai
        ? `<p>Send the text of ${esc(e.code)} (${e.content.length.toLocaleString()} characters${parts>1?`, in ${parts} parts`:''}) to <b>${esc(ai.model)}</b> at ${esc(ai.baseUrl)}?</p><p class="muted">The text leaves this server. ${/localhost|127\.0\.0\.1|::1/.test(ai.baseUrl)?'This looks like a local model.':'Your provider may charge for this request.'} Suggestions are kept only where the quoted passage appears word for word in the source, and they stay labeled as AI interpretations.</p>${e.content.length>96000?'<p style="color:var(--warn)">Only the first 96,000 characters will be analyzed.</p>':''}<div class="row"><button class="btn primary" data-act="ai-run" data-id="${e.id}">Send and extract</button><button class="btn ghost" data-act="ai-cancel">Cancel</button></div>`
        : `<p>No AI provider is set up for your account.</p><div class="row"><button class="btn primary" data-act="account">Set up a provider</button><button class="btn ghost" data-act="ai-cancel">Cancel</button></div>`}</div>`;
    }
    btns.push(`<button class="btn sm" data-act="ai-confirm" data-id="${e.id}">${c.aiRuns&&c.aiRuns[e.id]?'Run AI extraction again':'AI extraction'}</button>`);
    if(c.aiRuns && c.aiRuns[e.id]) btns.push(`<button class="btn sm ghost faintbtn" data-act="ai-remove" data-id="${e.id}">Remove AI suggestions</button>`);
  }
  return btns.length ? `<div class="row">${btns.join('')}</div>` : '';
};
P.inspExtras = function(c, a, sel){
  if(!P.on) return '';
  const h = [];
  if(sel.type==='node'){
    const en = sel.en;
    if(S.user && !P.isTransient()){
      if(en.type==='domain') h.push(`<button class="btn sm" data-act="connector" data-c="rdap" data-in="${esc(en.name)}">Registration lookup (RDAP)</button>`);
      if(en.type==='org') h.push(`<button class="btn sm" data-act="connector" data-c="wikidata" data-in="${esc(en.name)}">Search Wikidata</button>`);
    }
    h.push(P.discussBtn('ent:'+en.key, en.name));
  } else h.push(P.discussBtn('edge:'+sel.ed.key, `${nameOf(a,sel.ed.from)} ${sel.ed.label} ${nameOf(a,sel.ed.to)}`));
  return `<div class="row">${h.join('')}</div>`;
};
async function runConnector(name, input){
  modal(`<div class="head"><h2>${esc(S.config.connectors[name].label)}</h2><button class="btn ghost" data-act="close-modal">Close</button></div><p class="muted">Looking up ${esc(input)}…</p>`);
  try{
    const r = await api('/connectors/'+name, {method:'POST', body:{input}});
    S.lastConnector = {name, input, ...r};
    modal(`<div class="head"><div><p class="eyebrow">${esc(S.config.connectors[name].source)} · retrieved ${fmtTime(new Date().toISOString())}</p><h2>${esc(S.config.connectors[name].label)}</h2></div><button class="btn ghost" data-act="close-modal">Close</button></div>
      <div class="sect" style="gap:8px">${r.summary.map(l=>`<p style="font-size:13.5px;overflow-wrap:anywhere">${esc(l)}</p>`).join('')}</div>
      <p class="faint mono" style="font-size:11px;word-break:break-all">${esc(r.sourceUrl)}</p>
      ${canEdit(cur())?'<div class="row"><button class="btn primary" data-act="save-connector">Save as evidence</button><span class="faint" style="font-size:12px">Saves this summary with its source and a SHA-256 hash.</span></div>':''}`);
  }catch(e){ modal(`<div class="head"><h2>${esc(S.config.connectors[name].label)}</h2><button class="btn ghost" data-act="close-modal">Close</button></div><p style="color:var(--bad)">${esc(e.message)}</p>`); }
}

/* ---------- challenge, share and fork ---------- */
async function loadChallenge(id){
  S.loadError = null;
  try{
    const r = await api('/challenges/'+encodeURIComponent(id));
    if(S.page!=='challenge' || S.arg!==id) return;
    const doc = normalizeCase(r.doc); doc.id = 'view_'+id;
    S.view = {doc, meta:r}; ver++;
    await loadCounts('challenge:'+id);
  }catch(e){ S.loadError = e.message; }
  render();
}
async function loadShare(id){
  S.loadError = null;
  try{
    const k = (location.hash.match(/k=([A-Za-z0-9_-]+)/)||[])[1];
    if(!k) throw new Error('This link is missing its decryption key. Ask for the full link, including the part after #.');
    const r = await api('/shares/'+encodeURIComponent(id));
    const key = await crypto.subtle.importKey('raw', unb64url(k), 'AES-GCM', false, ['decrypt']);
    let plain;
    try{ plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:unb64(r.iv)}, key, unb64(r.ciphertext)); }
    catch(x){ throw new Error('The link key does not match this share. It may have been copied incompletely.'); }
    const j = JSON.parse(new TextDecoder().decode(plain));
    const doc = normalizeCase(j.case); doc.id = 'view_share_'+id;
    S.view = {doc, expires:r.expires}; ver++;
  }catch(e){ S.loadError = e.message; }
  render();
}
async function forkCurrent(fromLabel){
  const src = cur();
  const d = JSON.parse(JSON.stringify(src));
  d.id = uid('case'); d.title = src.title + ' (fork)'; d.created = d.updated = new Date().toISOString();
  d.log = [{t:d.created, msg:fromLabel}];
  if(!(await P.createCase(d))) return;
  store.cases.unshift(d); store.activeId = d.id; ui.tab = 'graph';
  toast('Forked into your workspace'); go('/');
}

/* ---------- lab, development space, profiles ---------- */
async function renderLab(){
  $('#main').innerHTML = `<div class="page sect"><div><p class="eyebrow">Public investigation lab</p><h1 style="font-size:34px">Shared challenges</h1></div>
    <p class="muted" style="max-width:72ch">Cases investigators on this server chose to publish, built from fictional, consented or licensed public-interest material. Open one to test your own reasoning, compare conclusions in the discussion, or fork it into your workspace. To publish your own, open a case and choose Share.</p><div id="labcards" class="cards"><p class="muted">Loading…</p></div></div>`;
  try{
    const list = await api('/challenges');
    $('#labcards').innerHTML = list.map(x=>`<a class="card" href="/lab/${esc(x.id)}" data-nav="/lab/${esc(x.id)}" style="text-decoration:none"><p class="eyebrow">${x.sources} sources · ${x.comments} comments</p><h3>${esc(x.title)}</h3><p class="muted" style="font-size:13px">${esc((x.summary||'').slice(0,220))}${(x.summary||'').length>220?'…':''}</p><p class="faint mono" style="font-size:11px">${esc(x.author.displayName)} · ${fmtDate(x.updated)}</p></a>`).join('') || '<div class="empty">Nothing has been published yet.</div>';
  }catch(e){ $('#labcards').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
}
async function renderDev(){
  $('#main').innerHTML = `<div class="page sect"><div><p class="eyebrow">Collaborative development</p><h1 style="font-size:34px">Build Vesica with us</h1></div><div id="devbody"><p class="muted">Loading…</p></div></div>`;
  try{
    const [d, reqs] = await Promise.all([api('/dev'), api('/feedback/public')]);
    $('#devbody').innerHTML = `<div class="rgrid" style="grid-template-columns:minmax(0,1.618fr) minmax(0,1fr)">
      <div class="sect" style="gap:13px">
        <div class="banner">${d.repoUrl?`Source code, issues and pull requests: <a href="${esc(d.repoUrl)}" target="_blank" rel="noopener">${esc(d.repoUrl)}</a>`:'This server has no repository link configured. Set REPO_URL to show one here.'}</div>
        <article class="panel md">${d.roadmap?mdToHtml(d.roadmap):'<p class="muted">No roadmap file found.</p>'}</article>
        ${d.contributing?`<details class="more"><summary>How to contribute</summary><article class="panel md" style="margin-top:8px">${mdToHtml(d.contributing)}</article></details>`:''}
      </div>
      <div class="sect" style="gap:13px"><h3>Requested features</h3>
        <div>${reqs.map(r=>`<div class="req"><button class="vote ${r.mine?'on':''}" data-act="vote" data-id="${esc(r.id)}" aria-pressed="${r.mine}" ${S.user?'':'disabled title="Sign in to vote"'}><span>▲</span><span class="mono">${r.votes}</span></button><div><p style="font-size:13.5px;white-space:pre-wrap">${esc(r.body)}</p><p class="faint" style="font-size:11.5px">${esc(r.type)} · ${esc(r.status)} · ${fmtDate(r.created)}</p></div></div>`).join('') || '<p class="muted" style="font-size:13px">No public requests yet.</p>'}</div>
        <div class="panel sect" style="gap:8px"><p class="eyebrow">Suggest something</p>
          <select id="fb-type"><option>Feature request</option><option>Bug</option><option>Missing feature</option><option>Reasoning error</option><option>Usability problem</option><option>Workflow suggestion</option></select>
          <textarea id="fb-text" rows="4" maxlength="5000" placeholder="What should Vesica do, and what problem does it solve for you?"></textarea>
          <label class="row" style="font-size:12.5px"><input type="checkbox" id="fb-public" checked> List publicly so others can vote</label>
          <button class="btn primary" data-act="send-fb">Send</button><p id="fb-msg" style="font-size:12.5px"></p></div>
      </div></div>`;
  }catch(e){ $('#devbody').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
}
async function renderProfile(){
  $('#main').innerHTML = `<div class="page"><p class="muted">Loading…</p></div>`;
  try{
    const u = await api('/users/'+encodeURIComponent(S.arg));
    $('#main').innerHTML = `<div class="page sect" style="max-width:760px"><div><p class="eyebrow">Contributor · joined ${fmtDate(u.joined)}</p><h1 style="font-size:34px">${esc(u.displayName)}</h1><p class="faint mono">@${esc(u.username)}</p></div>
      ${u.bio?`<p style="max-width:65ch;white-space:pre-wrap">${esc(u.bio)}</p>`:''}
      ${u.links.length?`<div class="row">${u.links.map(l=>`<a class="btn sm" href="${esc(l)}" target="_blank" rel="noopener nofollow">${esc(l.replace(/^https?:\/\//,'').replace(/\/$/,''))}</a>`).join('')}</div>`:''}
      <div><h3>Published challenges</h3><div class="cards" style="margin-top:8px">${u.challenges.map(x=>`<a class="card" href="/lab/${esc(x.id)}" data-nav="/lab/${esc(x.id)}" style="text-decoration:none"><h3>${esc(x.title)}</h3><p class="muted" style="font-size:13px">${esc((x.summary||'').slice(0,160))}</p><p class="faint mono" style="font-size:11px">${fmtDate(x.published)}</p></a>`).join('') || '<p class="muted">None yet.</p>'}</div></div>
      <p class="faint" style="font-size:12.5px">${u.labComments} comment${u.labComments===1?'':'s'} in lab discussions.</p>
      ${S.user && S.user.username===u.username?'<button class="btn" data-act="account">Edit profile</button>':''}</div>`;
  }catch(e){ $('#main').innerHTML = `<div class="page"><p style="color:var(--bad)">${esc(e.message)}</p></div>`; }
}

/* ---------- account, AI provider, admin ---------- */
async function accountModal(){
  let me, ai;
  try{ [me, ai] = await Promise.all([api('/me'), api('/me/ai')]); }catch(e){ toast(e.message); return; }
  S.ai = ai;
  const prov = S.config.providers;
  modal(`<div class="head"><div><p class="eyebrow">Account</p><h2>${esc(me.displayName)} <span class="faint mono" style="font-size:13px">@${esc(me.username)}</span></h2></div><button class="btn ghost" data-act="close-modal">Close</button></div>
    <section class="sect" style="gap:8px"><h3>Profile</h3><p class="muted" style="font-size:13px">Shown on your public contributor page, <a href="/u/${esc(me.username)}" data-nav="/u/${esc(me.username)}">/u/${esc(me.username)}</a>.</p>
      <label class="f"><span>Display name</span><input type="text" id="pf-name" value="${esc(me.displayName)}" maxlength="80"></label>
      <label class="f"><span>About you</span><textarea id="pf-bio" rows="3" maxlength="1000">${esc(me.bio)}</textarea></label>
      <label class="f"><span>Links, one per line (GitHub, website)</span><textarea id="pf-links" rows="2">${esc(me.links.join('\n'))}</textarea></label>
      <div class="row"><button class="btn" data-act="save-profile">Save profile</button><span id="pf-msg" style="font-size:12.5px"></span></div></section>
    <section class="sect" style="gap:8px"><h3>AI extraction provider</h3>
      <p class="muted" style="font-size:13px">Optional. Vesica never calls a model on its own: you start each run and see what will be sent. Your key is encrypted on this server and never shown again.${ai.configured?` Current key: ${esc(ai.keyHint)}.`:''}</p>
      <div class="grid2"><label class="f"><span>Provider</span><select id="ai-provider">${Object.entries(prov).map(([k,v])=>`<option value="${k}" ${ai.provider===k?'selected':''}>${esc(v.label)}</option>`).join('')}</select></label>
      <label class="f"><span>Model</span><input type="text" id="ai-model" value="${esc(ai.model||prov[ai.provider||'anthropic'].model)}"></label></div>
      <label class="f"><span>Base URL</span><input type="text" id="ai-base" value="${esc(ai.baseUrl||prov[ai.provider||'anthropic'].baseUrl)}"></label>
      <label class="f"><span>API key${ai.configured?' (leave blank to keep the current key)':''}</span><input type="password" id="ai-key" autocomplete="off" placeholder="${ai.configured?'••••••••':''}"></label>
      <p class="faint" style="font-size:12px">For a local model such as Ollama, choose OpenAI-compatible with base URL http://localhost:11434/v1, leave the key blank, and start the server with AI_ALLOW_PRIVATE_BASEURL=1.</p>
      <div class="row"><button class="btn" data-act="save-ai">Save provider</button>${ai.configured?'<button class="btn ghost danger" data-act="del-ai">Remove</button>':''}<span id="ai-msg" style="font-size:12.5px"></span></div></section>
    <section class="sect" style="gap:8px"><h3>Password</h3>
      <div class="grid2"><label class="f"><span>Current password</span><input type="password" id="pw-cur" autocomplete="current-password"></label><label class="f"><span>New password</span><input type="password" id="pw-new" autocomplete="new-password"></label></div>
      <div class="row"><button class="btn" data-act="save-pw">Change password</button><span id="pw-msg" style="font-size:12.5px"></span></div></section>
    <div class="row">${me.isAdmin?'<button class="btn" data-act="admin">Administration</button>':''}<button class="btn ghost danger" data-act="logout">Sign out</button></div>`);
}
async function adminModal(){
  let fb, au;
  try{ [fb, au] = await Promise.all([api('/admin/feedback'), api('/admin/audit')]); }catch(e){ toast(e.message); return; }
  modal(`<div class="head"><h2>Administration</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <h3>Feedback (${fb.length})</h3>
    <div class="tbl-wrap"><table><tr><th>Received</th><th>Type</th><th>Message</th><th>From</th><th>Status</th><th>Public</th></tr>${fb.map(f=>`<tr><td class="mono">${fmtTime(f.created)}</td><td>${esc(f.type)}</td><td style="white-space:pre-wrap;min-width:220px">${esc(f.body)}</td><td>${esc(f.username||'anonymous')}</td><td><select data-fbstatus="${esc(f.id)}">${['new','planned','in progress','done','declined','hidden'].map(s=>`<option ${f.status===s?'selected':''}>${s}</option>`).join('')}</select></td><td><input type="checkbox" data-fbpublic="${esc(f.id)}" ${f.public?'checked':''} aria-label="Public"></td></tr>`).join('')}</table></div>
    <h3>Audit log (latest ${au.length})</h3>
    <div class="tbl-wrap" style="max-height:40vh"><table><tr><th>Time</th><th>User</th><th>Action</th><th>Target</th><th>Detail</th></tr>${au.map(x=>`<tr><td class="mono">${fmtTime(x.at)}</td><td>${esc(x.username||'')}</td><td class="mono">${esc(x.action)}</td><td class="mono" style="word-break:break-all">${esc(x.target||'')}</td><td class="mono" style="word-break:break-all;font-size:11px">${esc(x.detail||'')}</td></tr>`).join('')}</table></div>`);
}
P.methodModal = function(){
  const live = P.on;
  const rows = [['Case library, duplicate, archive, import and export', true],['Evidence from text, files, CSV and JSON, with SHA-256 for text and originals', true],['Web page capture with SSRF protection, robots.txt and stored originals', live],['PDF text extraction and image EXIF metadata', live],['Bulk upload of up to 25 files', live],['Rule-based extraction plus custom regex rules', true],['AI extraction with your own key, verified against the source text', live],['Graph with source-linked relationships, status, path tracing and hypotheses', true],['Deductive rule engine, inductive statistics, competing-hypotheses matrix, Compare all', true],['Timeline, contradiction detection, tasks and Markdown report', true],['Case members with edit or view access and live updates', live],['End-to-end encrypted share links', live],['Public investigation lab, discussions and contributor profiles', live],['Domain registration (RDAP), Internet Archive and Wikidata connectors', live],['OCR for scanned PDFs and images', live && S.config.ocr]];
  modal(`<div class="head"><h2>How Vesica works</h2><button class="btn ghost" data-act="close-modal">Close</button></div>
    <ol class="principles" style="padding:0;margin:0">
      <li><span><b>Evidence stays traceable.</b> Every entity, link and conclusion points back to the passage it came from, and each source is fingerprinted with SHA-256.</span></li>
      <li><span><b>Stated is not proven.</b> A relationship appears only where a source states it, and stays a source claim until you verify it. Two names in one sentence are not a connection.</span></li>
      <li><span><b>Machines suggest, people decide.</b> AI suggestions are kept only when their quote appears word for word in the source, and stay labeled until you verify them.</span></li>
      <li><span><b>Contradictions stay visible.</b> Conflicting claims are shown side by side and stay open until you decide what they mean.</span></li>
      <li><span><b>Different methods answer different questions.</b> Deduction for what must follow, induction for what patterns show, abduction for what best explains.</span></li>
      <li><span><b>Private by default.</b> Cases are visible only to you and the people you add. Nothing is published without two explicit confirmations.</span></li>
    </ol>
    <h3 style="margin-top:8px">On this ${live?'server':'page'}</h3>
    <div class="tbl-wrap"><table class="status-list">${rows.map(([f,ok])=>`<tr><td>${ok?'<span class="chip ok">available</span>':'<span class="chip">not enabled</span>'}</td><td>${esc(f)}</td></tr>`).join('')}</table></div>
    <h3 style="margin-top:8px">Send feedback</h3>
    <div class="grid2"><label class="f"><span>Type</span><select id="fb-type"><option>Bug</option><option>Feature request</option><option>Missing feature</option><option>Reasoning error</option><option>Usability problem</option><option>Workflow suggestion</option></select></label></div>
    <label class="f"><span>What happened or what you need</span><textarea id="fb-text" rows="4" maxlength="5000"></textarea></label>
    ${live?'<label class="row" style="font-size:12.5px"><input type="checkbox" id="fb-public"> List publicly as a feature request others can vote on</label>':''}
    <div class="row"><button class="btn" data-act="${live?'send-fb':'copy-fb'}">${live?'Send feedback':'Copy feedback'}</button><span id="fb-msg" class="faint" style="font-size:12px">${live?'Case contents are never attached.':'This copy has no server, so feedback is copied for you to send. Case contents are never included.'}</span></div>`);
};

/* ---------- actions ---------- */
P.click = async function(act, b){
  const c = cur();
  switch(act){
    case 'auth-toggle': renderAuth(S.authMode==='login'?'register':'login'); break;
    case 'account': await accountModal(); break;
    case 'admin': await adminModal(); break;
    case 'logout': await api('/auth/logout', {method:'POST', body:{}}).catch(()=>{}); location.href = '/'; break;
    case 'save-profile': {
      const links = $('#pf-links').value.split('\n').map(s=>s.trim()).filter(Boolean);
      try{ await api('/me', {method:'PATCH', body:{displayName:$('#pf-name').value, bio:$('#pf-bio').value, links}}); S.user.displayName = $('#pf-name').value.trim()||S.user.displayName; $('#pf-msg').textContent = 'Saved'; renderChrome(); }
      catch(e){ $('#pf-msg').textContent = e.message; $('#pf-msg').style.color = 'var(--bad)'; }
      break;
    }
    case 'save-ai': {
      const body = {provider:$('#ai-provider').value, model:$('#ai-model').value.trim(), baseUrl:$('#ai-base').value.trim()};
      if($('#ai-key').value.trim()) body.apiKey = $('#ai-key').value.trim();
      try{ await api('/me/ai', {method:'PUT', body}); S.ai = await api('/me/ai'); $('#ai-key').value = ''; $('#ai-msg').textContent = 'Saved. Key '+S.ai.keyHint; }
      catch(e){ $('#ai-msg').textContent = e.message; $('#ai-msg').style.color = 'var(--bad)'; }
      break;
    }
    case 'del-ai': await api('/me/ai', {method:'DELETE'}); S.ai = {configured:false}; await accountModal(); break;
    case 'save-pw': try{ await api('/me/password', {method:'POST', body:{current:$('#pw-cur').value, next:$('#pw-new').value}}); $('#pw-msg').textContent = 'Password changed. Other sessions were signed out.'; $('#pw-cur').value = $('#pw-new').value = ''; }catch(e){ $('#pw-msg').textContent = e.message; $('#pw-msg').style.color = 'var(--bad)'; } break;
    case 'conflict-theirs': { const k = S.conflict; const i = store.cases.findIndex(x=>x.id===k.id); if(i>=0) store.cases[i] = normalizeCase(k.current.doc); S.versions[k.id] = k.current.version; ver++; closeModal(); render(); toast('Loaded the latest version'); break; }
    case 'conflict-mine': { const k = S.conflict; S.versions[k.id] = k.current.version; S.dirty.add(k.id); closeModal(); await flush(); break; }
    case 'share-case': await shareModal(); break;
    case 'member-add': try{ await api(`/cases/${c.id}/members`, {method:'POST', body:{username:$('#mb-user').value.trim(), role:$('#mb-role').value}}); touch(c, `Shared with ${$('#mb-user').value.trim()}`); await shareModal(); }catch(e){ $('#mb-err').textContent = e.message; } break;
    case 'member-del': try{ await api(`/cases/${c.id}/members/${encodeURIComponent(b.dataset.u)}`, {method:'DELETE'}); if(b.dataset.u===S.user.username){ closeModal(); store.cases = store.cases.filter(x=>x.id!==c.id); store.activeId = (store.cases[0]||{}).id; render(); toast('You left the case'); } else await shareModal(); }catch(e){ toast(e.message); } break;
    case 'share-link': {
      try{
        const key = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
        const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
        const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, k, new TextEncoder().encode(JSON.stringify({vesica:1, case:c}))));
        const r = await api('/shares', {method:'POST', body:{ciphertext:b64(ct), iv:b64(iv), days:+$('#sh-days').value}});
        const link = `${location.origin}/s/${r.id}#k=${b64url(key)}`;
        $('#sh-out').innerHTML = `<div class="row"><input type="text" readonly value="${esc(link)}" id="sh-link" style="flex:1 1 240px" class="mono"><button class="btn" data-act="copy-link">Copy</button></div><p class="faint" style="font-size:12px">Expires ${fmtDate(r.expires)}. Anyone with the full link can read this copy. It does not update when the case changes.</p>`;
        touch(c, 'Created an encrypted share link');
      }catch(e){ $('#sh-out').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
      break;
    }
    case 'copy-link': copyText($('#sh-link').value, b); break;
    case 'publish': {
      const err = $('#pb-err'); err.textContent = '';
      if(!$('#pb-c1').checked || !$('#pb-c2').checked){ err.textContent = 'Confirm both statements before publishing.'; return; }
      try{ const r = await api(`/cases/${c.id}/publish`, {method:'POST', body:{title:$('#pb-title').value.trim(), summary:$('#pb-sum').value, includeTasks:$('#pb-tasks').checked, consent:{material:true, snapshot:true}}}); touch(c, 'Published a snapshot to the lab'); toast('Published'); go('/lab/'+r.id); }
      catch(e){ err.textContent = e.message; }
      break;
    }
    case 'unpublish': try{ await api(`/cases/${c.id}/publish`, {method:'DELETE'}); touch(c, 'Unpublished from the lab'); toast('Removed from the lab'); await shareModal(); }catch(e){ toast(e.message); } break;
    case 'fork': await forkCurrent(`Forked from lab challenge "${S.view.meta.title}" by ${S.view.meta.author.username}`); break;
    case 'import-share': await forkCurrent('Imported from an encrypted share link'); break;
    case 'discuss': await discussModal(b.dataset.anchor, b.dataset.title); break;
    case 'reply': await discussModal(b.dataset.anchor, b.dataset.title, b.dataset.id); break;
    case 'post-comment': {
      const body = $('#cm-body').value.trim(); if(!body) return;
      try{ await api('/comments', {method:'POST', body:{scope:scopeFor(cur()), anchor:b.dataset.anchor, body, parentId:b.dataset.parent||undefined}}); await loadCounts(scopeFor(cur())); await discussModal(b.dataset.anchor, b.dataset.title); }
      catch(e){ toast(e.message); }
      break;
    }
    case 'del-comment': try{ await api('/comments/'+b.dataset.id, {method:'DELETE'}); await loadCounts(scopeFor(cur())); await discussModal(b.dataset.anchor, b.dataset.title); }catch(e){ toast(e.message); } break;
    case 'connector': await runConnector(b.dataset.c, b.dataset.in); break;
    case 'save-connector': {
      const r = S.lastConnector; const content = r.summary.join('\n');
      await addEvidence(c, {id:uid('ev'), title:`${S.config.connectors[r.name].label}: ${r.input}`, kind:'text', source:r.sourceUrl, published:'', collected:new Date().toISOString(), content, hash:await sha256(content), size:content.length, meta:{connector:r.name, query:r.input}});
      closeModal(); renderMain(); toast('Saved as evidence');
      break;
    }
    case 'ingest-url': {
      const url = $('#ev-url').value.trim(); const st = $('#ingest-status'); if(!url) return;
      b.disabled = true; st.innerHTML = `<p class="muted" style="font-size:13px">Fetching ${esc(url)}…</p>`;
      try{ const ev = await api(`/cases/${c.id}/ingest/url`, {method:'POST', body:{url}}); await addEvidence(c, ev); ui.addOpen = false; ui.openEv = ev.id; renderMain(); toast(`${ev.code} captured${ev.warnings&&ev.warnings.length?' with warnings':''}`); }
      catch(e){ st.innerHTML = `<p style="color:var(--bad);font-size:13px">${esc(e.message)}</p>`; b.disabled = false; }
      break;
    }
    case 'ai-confirm': ui.aiConfirm = b.dataset.id; ui.openEv = b.dataset.id; renderView(); break;
    case 'ai-cancel': ui.aiConfirm = null; renderView(); break;
    case 'ai-run': {
      const ev = evById(c, b.dataset.id); b.disabled = true; b.textContent = 'Extracting…';
      try{
        const r = await api(`/cases/${c.id}/ai-extract`, {method:'POST', body:{evidenceId:ev.id}});
        c.aiRuns = c.aiRuns || {}; c.aiRuns[ev.id] = {provider:r.provider, model:r.model, at:r.at, entities:r.entities, relations:r.relations, dropped:r.dropped};
        ui.aiConfirm = null; touch(c, `AI extraction on ${ev.code}: ${r.entities.length} entities, ${r.relations.length} relations kept`);
        renderMain();
        const d = r.dropped.entities + r.dropped.relations;
        toast(`${r.entities.length} entities and ${r.relations.length} relations suggested${d?`. ${d} dropped because their quotes were not in the source`:''}${r.truncated?'. Long source: only the first part was analyzed':''}`);
      }catch(e){ b.disabled = false; b.textContent = 'Send and extract'; toast(e.message); }
      break;
    }
    case 'ai-remove': { const ev = evById(c, b.dataset.id); delete c.aiRuns[ev.id]; touch(c, `Removed AI suggestions for ${ev.code}`); renderMain(); break; }
    case 'send-fb': {
      const msg = $('#fb-msg');
      try{ await api('/feedback', {method:'POST', body:{type:$('#fb-type').value, body:$('#fb-text').value, public:!!($('#fb-public')&&$('#fb-public').checked)}}); msg.textContent = 'Thanks. Your feedback was sent.'; msg.style.color = 'var(--ok)'; $('#fb-text').value = ''; if(S.page==='dev') renderDev(); }
      catch(e){ msg.textContent = e.message; msg.style.color = 'var(--bad)'; }
      break;
    }
    case 'vote': try{ await api(`/feedback/${b.dataset.id}/vote`, {method:'POST', body:{}}); renderDev(); }catch(e){ toast(e.message); } break;
  }
};
P.change = async function(t){
  const c = cur();
  if(t.id==='ev-files' && t.files.length){
    const st = $('#ingest-status'); const fd = new FormData();
    [...t.files].forEach(f=>fd.append('files', f, f.name));
    st.innerHTML = `<p class="muted" style="font-size:13px">Processing ${t.files.length} file${t.files.length>1?'s':''}…</p>`;
    try{
      const res = await api(`/cases/${c.id}/ingest/files`, {method:'POST', form:fd});
      const ok = res.filter(r=>r.ok);
      for(const r of ok){ r.evidence.code = nextCode(c); c.evidence.push(r.evidence); }
      if(ok.length) touch(c, `Added ${ok.length} file${ok.length>1?'s':''}: ${ok.map(r=>r.evidence.code).join(', ')}`);
      const bad = res.filter(r=>!r.ok);
      if(!bad.length){ ui.addOpen = false; renderMain(); toast(`${ok.length} source${ok.length===1?'':'s'} added`); }
      else { renderMain(); ui.addOpen = true; renderView(); $('#ingest-status').innerHTML = `${ok.length?`<p class="faint" style="font-size:13px">${ok.length} added.</p>`:''}${bad.map(x=>`<p style="color:var(--bad);font-size:13px">${esc(x.error)}</p>`).join('')}`; }
    }catch(e){ st.innerHTML = `<p style="color:var(--bad);font-size:13px">${esc(e.message)}</p>`; }
    return;
  }
  if(t.id==='ai-provider'){ const p = S.config.providers[t.value]; $('#ai-model').value = p.model; $('#ai-base').value = p.baseUrl; return; }
  if(t.dataset.fbstatus){ await api('/admin/feedback/'+t.dataset.fbstatus, {method:'PATCH', body:{status:t.value}}).catch(e=>toast(e.message)); return; }
  if(t.dataset.fbpublic){ await api('/admin/feedback/'+t.dataset.fbpublic, {method:'PATCH', body:{public:t.checked}}).catch(e=>toast(e.message)); return; }
};
})();
