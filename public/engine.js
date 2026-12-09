/* ===== Vesica engine: extraction, contradictions, reasoning (pure functions) ===== */
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH_RE = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const ORG_SUFFIX = 'Ltd|Limited|LLC|LLP|Inc|Corp|Corporation|Holdings|Group|Bank|Foundation|Trust|Committee|Council|Ministry|Agency|Authority|GmbH|AG|PLC|Partners|Fund|Institute|University|Association|Company|Commission|Department|Bureau|Registry';
const ADDR_SUFFIX = 'Street|St|Road|Rd|Avenue|Ave|Row|Lane|Ln|Way|Boulevard|Blvd|Square|Sq|Quay|Drive|Place|Court|Terrace|Close|Crescent|Parade|Wharf|Highway|Hwy';
const TITLES = 'Mr|Ms|Mrs|Dr|Prof|Councillor|Councilor|Senator|Minister|Mayor|Judge|Sir|Dame|Director|President|Chairman|Chairwoman|Chair|Inspector|Captain|General|Colonel|Ambassador|Governor|Commissioner|Auditor';
const ROLE_WORDS = 'director|chair|chairman|chairwoman|chief executive|ceo|cfo|founder|co-founder|owner|beneficial owner|shareholder|secretary|treasurer|manager|partner|official|minister|councillor|spokesperson|employee|signatory|agent|auditor|trustee|nominee|lawyer|accountant|consultant|adviser|advisor|officer';
const VERBS_AFTER = 'said|says|signed|chaired|chairs|founded|owns|owned|paid|received|transferred|resigned|met|wrote|stated|approved|registered|controls|controlled|directs|directed|denied|confirmed|declined|told|joined|left|sold|bought|acquired|incorporated|filed';
const CAP_STOP = new Set(['The','On','In','At','By','From','And','But','Or','Its','It','This','That','These','Those','Contact','A','An','As','Of','For','To','With','After','Before','During','When','While','Under','Per','Our','Their','His','Her','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday','Page','Section','Table','Figure','Source','Note','Fictional','Registry']);
const COUNTRIES = ['United States','United Kingdom','Canada','Mexico','Brazil','Argentina','Germany','France','Spain','Italy','Netherlands','Belgium','Switzerland','Austria','Poland','Ukraine','Russia','Turkey','Cyprus','Malta','Greece','Israel','Egypt','Nigeria','Kenya','South Africa','Saudi Arabia','United Arab Emirates','Qatar','Iran','Iraq','India','Pakistan','China','Hong Kong','Singapore','Japan','South Korea','Indonesia','Malaysia','Australia','New Zealand','Panama','Seychelles','Luxembourg','Liechtenstein','Ireland','Estonia','Latvia','Lithuania','Georgia','Armenia','Azerbaijan','Kazakhstan','Belize','Bermuda','Delaware'];
const GRAPH_TYPES = ['person','org','location','address','domain','email','custom'];

const RELATIONS = [
  [/\bdirector (?:of|at)\b|\bdirects\b/, 'director of'],
  [/\bchair(?:ed|s|man|woman|person)?\b/, 'chaired'],
  [/\bshareholder (?:of|in)\b/, 'shareholder of'],
  [/\bbeneficial owner of\b|\bowner of\b|\bowns\b|\bowned\b/, 'owns'],
  [/\bfounder of\b|\bfounded\b/, 'founded'],
  [/\bsubsidiary of\b/, 'subsidiary of'],
  [/\bregistered (?:at|in|to)\b/, 'registered at'],
  [/\bincorporated\b.*\bin\s*$/, 'incorporated in'],
  [/\bawarded\b.*\bto\s*$/, 'awarded contract to'],
  [/\bpaid\b|\bpayment(?:s)? to\b|\btransferred\b.*\bto\s*$/, 'paid'],
  [/\bacquired\b|\bbought\b/, 'acquired'],
  [/\bemploy(?:ed|ee) (?:by|of|at)\b|\bworks for\b/, 'employed by'],
  [/\bsigned\b.*\bwith\s*$/, 'signed with'],
  [/\bwebsite\b|\bdomain\b/, 'uses domain'],
  [/\bemail\b|\bcontact address\b/, 'uses email'],
  [/\blocated (?:at|in)\b|\bbased (?:at|in)\b|\boffices? (?:at|in)\b/, 'located at'],
];

function normSpace(s){ return String(s||'').replace(/\s+/g,' ').trim(); }
function keyName(s){ return normSpace(s).toLowerCase().replace(/[.,;:]+$/,''); }

function splitSentences(text){
  const t = normSpace(text);
  if(!t) return [];
  return t.split(/(?<!\b(?:Mr|Ms|Mrs|Dr|Prof|St|No|Co|Jr|Sr|Inc|vs|etc|e\.g|i\.e))(?<=[.!?])\s+(?=[A-Z0-9"“(])/).map(s=>s.trim()).filter(Boolean);
}

function toISO(day, month, year){
  const m = MONTHS.findIndex(x=>x.startsWith(String(month).toLowerCase().slice(0,3)));
  if(m<0) return null;
  const d = parseInt(day,10), y = parseInt(year,10);
  if(!(d>=1&&d<=31)) return null;
  return `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}

function overlaps(a,b){ return a.start < b.end && b.start < a.end; }
function pushSpan(list, sp){ if(!list.some(x=>overlaps(x,sp))) list.push(sp); }

/* Spans that don't depend on person detection */
function baseSpans(s, rules){
  const spans = [];
  const run = (re, fn) => { re.lastIndex = 0; let m; while((m = re.exec(s))){ const r = fn(m); if(r) pushSpan(spans, r); if(m[0].length===0) re.lastIndex++; } };
  // custom rules first (analyst intent wins)
  (rules||[]).forEach(r=>{
    let re; try{ re = new RegExp(r.pattern, 'g'); }catch(e){ return; }
    run(re, m=>({start:m.index, end:m.index+m[0].length, type:'custom', sub:r.name||'custom', name:m[0]}));
  });
  run(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, m=>({start:m.index,end:m.index+m[0].length,type:'email',name:m[0].toLowerCase()}));
  run(new RegExp(`\\b\\d{1,5}\\s+(?:[A-Z][a-z]+\\s+){1,3}(?:${ADDR_SUFFIX})\\b(?:,\\s*[A-Z][a-z]+(?:\\s+[A-Z][a-z]+){0,2})?`,'g'), m=>{
    const full = m[0].replace(/[.,]+$/,'');
    const parts = full.split(',');
    return {start:m.index,end:m.index+full.length,type:'address',name:full, city: parts[1]?parts[1].trim():null};
  });
  run(new RegExp(`\\b(?:[A-Z][\\w&'’-]*\\s+){1,5}(?:${ORG_SUFFIX})\\b`,'g'), m=>{
    let txt = m[0], start = m.index;
    let words = txt.split(/\s+/);
    while(words.length>2 && CAP_STOP.has(words[0])){ start += words[0].length + 1; words.shift(); }
    if(CAP_STOP.has(words[0]) && words.length<=2) return null;
    txt = words.join(' ');
    return {start, end:start+txt.length, type:'org', name:txt};
  });
  run(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\.?,?\\s+(\\d{4})\\b`,'g'), m=>{ const iso=toISO(m[1],m[2],m[3]); return iso?{start:m.index,end:m.index+m[0].length,type:'date',name:iso,raw:m[0]}:null; });
  run(new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`,'g'), m=>{ const iso=toISO(m[2],m[1],m[3]); return iso?{start:m.index,end:m.index+m[0].length,type:'date',name:iso,raw:m[0]}:null; });
  run(/\b(\d{4})-(\d{2})-(\d{2})\b/g, m=>({start:m.index,end:m.index+m[0].length,type:'date',name:m[0],raw:m[0]}));
  run(/(?:USD|EUR|GBP|US\$|\$|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|m|bn|k))?\b/g, m=>({start:m.index,end:m.index+m[0].length,type:'money',name:m[0]}));
  run(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|gov|edu|example|co|uk|info|biz|ru|cn|de|fr|eu|me|ai|app|xyz|online|site)\b/gi, m=>({start:m.index,end:m.index+m[0].length,type:'domain',name:m[0].toLowerCase()}));
  return spans;
}

function personCandidates(s, base){
  const out = [];
  const re = /\b[A-Z][a-z'’-]+(?:\s+(?:van|von|de|da|del|al|bin|der|le|la|di)?\s?[A-Z][a-z'’-]+){1,2}\b/g;
  let m;
  while((m = re.exec(s))){
    let txt = m[0], start = m.index;
    let words = txt.split(/\s+/);
    const titleRe = new RegExp(`^(?:${TITLES})\\.?$`);
    while(words.length && (CAP_STOP.has(words[0]) || titleRe.test(words[0]))){ start += words[0].length+1; words.shift(); }
    if(words.length<2) continue;
    if(words.some(w=>MONTHS.includes(w.toLowerCase()))) continue;
    txt = words.join(' ');
    const sp = {start, end:start+txt.length};
    if(base.some(b=>overlaps(b,sp))) continue;
    const before = s.slice(Math.max(0,start-16), start);
    const after = s.slice(sp.end, sp.end+40);
    const titled = new RegExp(`\\b(?:${TITLES})\\.?\\s$`).test(before);
    const role = new RegExp(`^,?\\s+(?:(?:is|was|the|a|an|as|its|former|acting)\\s+)*(?:${ROLE_WORDS})\\b`,'i').test(after);
    const verb = new RegExp(`^\\s+(?:${VERBS_AFTER})\\b`).test(after);
    if(titled||role||verb) out.push(txt);
  }
  return out;
}

function extractSentence(s, knownPersons, knownLocs, rules){
  const spans = baseSpans(s, rules);
  // persons: any occurrence of a name known anywhere in the case
  knownPersons.forEach(name=>{
    let i = s.indexOf(name);
    while(i>=0){ pushSpan(spans,{start:i,end:i+name.length,type:'person',name}); i = s.indexOf(name, i+name.length); }
  });
  // locations: countries, prepositional places, known places
  COUNTRIES.forEach(cn=>{ const i=s.indexOf(cn); if(i>=0 && /\b/.test(s[i-1]||' ')) pushSpan(spans,{start:i,end:i+cn.length,type:'location',name:cn}); });
  const lre = /\b(?:in|from|near|across|within|based in|outside)\s+((?:[A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?)\b/g; let m;
  while((m = lre.exec(s))){
    const name = m[1]; const start = m.index + m[0].length - name.length;
    const first = name.split(' ')[0];
    if(CAP_STOP.has(first) || MONTHS.includes(first.toLowerCase())) continue;
    pushSpan(spans,{start,end:start+name.length,type:'location',name});
  }
  knownLocs.forEach(name=>{ let i=s.indexOf(name); while(i>=0){ pushSpan(spans,{start:i,end:i+name.length,type:'location',name}); i=s.indexOf(name,i+name.length);} });
  spans.sort((a,b)=>a.start-b.start);
  return spans;
}

function entKey(type, name){ return type+':'+keyName(name); }

function isStructured(ev){ return ev.kind==='csv' || ev.kind==='json'; }
function isTextual(ev){ return !isStructured(ev) && typeof ev.content === 'string'; }

function analyze(c){
  const entities = new Map(), edges = new Map(), dates = [], claims = [], evSents = {};
  const knownPersons = new Set(), knownLocs = new Set();
  const textEv = c.evidence.filter(e=>!isStructured(e));
  const parsed = textEv.map(e=>({e, sents:splitSentences(e.content)}));
  // pass 1: person + address-city candidates
  parsed.forEach(p=>p.sents.forEach(s=>{
    const base = baseSpans(s, c.rules);
    personCandidates(s, base).forEach(n=>knownPersons.add(n));
    base.filter(b=>b.type==='address'&&b.city).forEach(b=>knownLocs.add(b.city));
  }));
  // remove persons that equal org words
  const addEnt = (type, name, mention, sub) => {
    const key = entKey(type,name);
    if(!entities.has(key)) entities.set(key,{key,type,name:normSpace(name),sub,mentions:[]});
    const en = entities.get(key);
    if(mention) en.mentions.push(mention);
    return en;
  };
  const addEdge = (from,to,label,kind,mention) => {
    if(from===to) return;
    const key = kind==='comention' ? 'co|'+[from,to].sort().join('|') : `${from}|${label}|${to}`;
    if(!edges.has(key)) edges.set(key,{key,from,to,label,kind,mentions:[]});
    const ed = edges.get(key);
    if(mention && !ed.mentions.some(x=>x.ev===mention.ev && x.si===mention.si)) ed.mentions.push(mention);
  };
  parsed.forEach(({e,sents})=>{
    evSents[e.id] = sents.map((s,si)=>{
      const spans = extractSentence(s, knownPersons, knownLocs, c.rules);
      spans.forEach(sp=>{
        const m = {ev:e.id, si, sentence:s, s:sp.start, e:sp.end};
        if(sp.type==='date'){ dates.push({iso:sp.name, raw:sp.raw, ev:e.id, si, sentence:s, s:sp.start, e:sp.end}); }
        const en = addEnt(sp.type, sp.name, m, sp.sub);
        sp.key = en.key;
        if(sp.type==='address' && sp.city){
          const loc = addEnt('location', sp.city, m);
          addEdge(en.key, loc.key, 'located in', 'claim', m);
        }
      });
      // relations between adjacent graph entities
      const g = spans.filter(sp=>GRAPH_TYPES.includes(sp.type));
      const linked = new Set();
      for(let i=0;i<g.length-1;i++){
        const a=g[i], b=g[i+1];
        const between = s.slice(a.end, b.start).toLowerCase();
        if(between.length>140) continue;
        const rel = RELATIONS.find(([re])=>re.test(between));
        if(rel){
          let label = rel[1];
          if(label==='registered at' && b.type!=='address' && b.type!=='location') continue;
          if(label==='uses domain' && b.type!=='domain') continue;
          if(label==='uses email' && b.type!=='email') continue;
          addEdge(a.key, b.key, label, 'claim', {ev:e.id, si, sentence:s, s:a.start, e:b.end});
          linked.add(a.key+'|'+b.key);
        }
      }
      for(let i=0;i<g.length;i++) for(let j=i+1;j<g.length;j++){
        if(g[i].key===g[j].key || linked.has(g[i].key+'|'+g[j].key)) continue;
        addEdge(g[i].key, g[j].key, 'co-mentioned', 'comention', {ev:e.id, si, sentence:s, s:g[i].start, e:g[j].end});
      }
      // claims: incorporation dates
      spans.forEach((sp,idx)=>{
        if(sp.type!=='org') return;
        const next = spans.slice(idx+1).find(x=>x.type==='date');
        if(!next) return;
        const between = s.slice(sp.end, next.start);
        const mm = between.match(/^\s+(?:was|is|had been)\s+(incorporated|registered|founded|established|dissolved)\s+on\s+$/i);
        if(mm) claims.push({subject:sp.key, attr:mm[1].toLowerCase()+' date', value:next.name, display:next.raw, ev:e.id, si, sentence:s});
      });
      return {text:s, spans};
    });
  });
  // claims: registered addresses from edges
  edges.forEach(ed=>{
    if(ed.label==='registered at') ed.mentions.forEach(m=>claims.push({subject:ed.from, attr:'registered address', value:ed.to, display:(entities.get(ed.to)||{}).name, ev:m.ev, si:m.si, sentence:m.sentence}));
  });
  // AI-suggested entities and relations: kept only where the quote is found verbatim in the source sentence
  const sentIndexFor = (evId, quote) => {
    const q = normSpace(quote).toLowerCase();
    const ss = evSents[evId] || [];
    let si = ss.findIndex(x => x.text.toLowerCase().includes(q));
    if(si < 0) si = ss.findIndex(x => q.includes(x.text.toLowerCase().slice(0, Math.min(40, x.text.length))));
    return si;
  };
  Object.entries(c.aiRuns || {}).forEach(([evId, run]) => {
    if(!evSents[evId]) return;
    const nameKey = {};
    (run.entities || []).forEach(en => {
      if(!GRAPH_TYPES.includes(en.type)) return;
      const si = sentIndexFor(evId, en.quote); if(si < 0) return;
      const s = evSents[evId][si].text; const pos = s.toLowerCase().indexOf(en.name.toLowerCase());
      const m = {ev:evId, si, sentence:s, s:pos<0?0:pos, e:pos<0?s.length:pos+en.name.length, ai:true};
      const existed = entities.has(entKey(en.type, en.name));
      const ent = addEnt(en.type, en.name, m);
      if(!existed) ent.aiOnly = true;
      nameKey[en.name.toLowerCase()] = ent.key;
    });
    (run.relations || []).forEach(r => {
      const from = nameKey[String(r.from).toLowerCase()], to = nameKey[String(r.to).toLowerCase()];
      if(!from || !to || from === to) return;
      if(edges.has(`${from}|${r.label}|${to}`)) return;
      const si = sentIndexFor(evId, r.quote); if(si < 0) return;
      const s = evSents[evId][si].text;
      const key = `ai|${from}|${r.label}|${to}`;
      if(!edges.has(key)) edges.set(key, {key, from, to, label:r.label, kind:'ai', mentions:[]});
      edges.get(key).mentions.push({ev:evId, si, sentence:s, s:0, e:s.length, ai:true});
    });
  });
  // manual edges
  (c.manualEdges||[]).forEach(me=>{ if(entities.has(me.from)&&entities.has(me.to)){ const key=me.id; edges.set(key,{key,from:me.from,to:me.to,label:me.label,kind:'manual',note:me.note,mentions:[]}); } });
  // contradictions
  const groups = {};
  claims.forEach(cl=>{ const k=cl.subject+'|'+cl.attr; (groups[k]=groups[k]||[]).push(cl); });
  const contradictions = [];
  Object.entries(groups).forEach(([k,list])=>{
    const vals = [...new Set(list.map(x=>x.value))];
    if(vals.length>1){
      contradictions.push({key:k, subject:list[0].subject, attr:list[0].attr, values:vals.map(v=>({value:v, display:list.find(x=>x.value===v).display, claims:list.filter(x=>x.value===v)}))});
    }
  });
  dates.sort((a,b)=>a.iso.localeCompare(b.iso));
  return {entities, edges, dates, claims, contradictions, evSents};
}

/* ---------- Structured data (CSV / JSON) ---------- */
function parseCSV(text){
  const rows=[]; let row=[], cur='', q=false;
  const t = String(text||'').replace(/\r/g,'');
  for(let i=0;i<t.length;i++){
    const ch=t[i];
    if(q){ if(ch==='"'){ if(t[i+1]==='"'){cur+='"';i++;} else q=false; } else cur+=ch; }
    else if(ch==='"') q=true;
    else if(ch===','){ row.push(cur); cur=''; }
    else if(ch==='\n'){ row.push(cur); rows.push(row); row=[]; cur=''; }
    else cur+=ch;
  }
  if(cur!==''||row.length){ row.push(cur); rows.push(row); }
  const clean = rows.filter(r=>r.some(x=>x.trim()!==''));
  if(!clean.length) return {cols:[], rows:[]};
  const cols = clean[0].map(x=>x.trim());
  return {cols, rows: clean.slice(1).map(r=>Object.fromEntries(cols.map((c,i)=>[c,(r[i]||'').trim()])))};
}
function tableOf(ev){
  if(ev.kind==='csv') return parseCSV(ev.content);
  if(ev.kind==='json'){
    try{
      let d = JSON.parse(ev.content);
      if(!Array.isArray(d)) d = Object.values(d).find(Array.isArray) || [d];
      const rows = d.filter(x=>x&&typeof x==='object').map(o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k, typeof v==='object'?JSON.stringify(v):String(v)])));
      const cols = [...new Set(rows.flatMap(r=>Object.keys(r)))];
      return {cols, rows};
    }catch(e){ return {cols:[], rows:[], error:'JSON could not be parsed: '+e.message}; }
  }
  return {cols:[], rows:[]};
}

/* ---------- Inductive ---------- */
function wilson(k,n,z=1.96){
  if(!n) return [0,0];
  const p=k/n, d=1+z*z/n, c=(p+z*z/(2*n))/d, h=z*Math.sqrt(p*(1-p)/n + z*z/(4*n*n))/d;
  return [Math.max(0,c-h), Math.min(1,c+h)];
}
function induce(table, col, val, split){
  const rows = table.rows.filter(r=>r[col]!==undefined && r[col]!=='');
  const n = rows.length, hits = rows.filter(r=>r[col]===val), k = hits.length;
  const ci = wilson(k,n);
  const exceptions = rows.filter(r=>r[col]!==val);
  let groups = null;
  if(split && split!==col){
    const g = {};
    rows.forEach(r=>{ const key=r[split]||'(blank)'; g[key]=g[key]||{k:0,n:0}; g[key].n++; if(r[col]===val) g[key].k++; });
    groups = Object.entries(g).map(([key,v])=>({key, ...v, p:v.k/v.n, ci:wilson(v.k,v.n)})).sort((a,b)=>String(a.key).localeCompare(String(b.key),undefined,{numeric:true}));
  }
  const warnings = [];
  if(n<30) warnings.push(`Small sample (n=${n}). The interval is wide and a few rows change the picture.`);
  if(n===0) warnings.push('No rows have a value in this column.');
  if(groups && groups.some(x=>x.n<5)) warnings.push('Some groups have fewer than 5 rows. Treat group differences as leads, not findings.');
  return {n,k,p:n?k/n:0,ci,exceptions,groups,warnings};
}

/* ---------- Deductive ---------- */
const STRIP_LEAD = /^(?:(?:every|all|each|any)\s+|(?:everything|anything|everyone|anyone|one|ones|thing|things|entity|entities|organi[sz]ations?|compan(?:y|ies)|persons?|people|individuals?)\s+(?:that|who|which)\s+|(?:must|should|shall|is|are|be|was|were)\s+|(?:a|an|the)\s+)+/;
const singular = w => w.length<=3 || /(ss|us|is|ous)$/.test(w) ? w : w.endsWith('ies') ? w.slice(0,-3)+'y' : w.endsWith('s') ? w.slice(0,-1) : w;
function normClass(s){ return normSpace(String(s).replace(/\[[^\]]*\]/g,'')).toLowerCase().replace(/[.;]+$/,'').replace(STRIP_LEAD,'').trim().split(' ').map(singular).join(' '); }
function normInd(s){ return normSpace(String(s).replace(/\[[^\]]*\]/g,'')).toLowerCase().replace(/^(?:the)\s+/,'').replace(/[.;]+$/,'').trim(); }
function parseAtom(text){
  const t = normSpace(String(text).replace(/\[[^\]]*\]/g,'')).replace(/[.;]+$/,'');
  let m = t.match(/^(.+?)\s+(?:is not|isn't|are not|does not|must not|cannot)\s+(.+)$/i);
  if(m) return {kind:'member', ind:normInd(m[1]), indDisp:m[1].trim(), cls:normClass(m[2]), clsDisp:m[2].trim(), neg:true};
  m = t.match(/^(.+?)\s+(?:belongs to|is part of|is in)\s+(.+)$/i);
  if(m) return {kind:'member', ind:normInd(m[1]), indDisp:m[1].trim(), cls:normClass('in '+m[2]), clsDisp:'in '+m[2].trim(), neg:false};
  m = t.match(/^(.+?)\s+(?:is|are|was|must|should|shall|has)\s+(.+)$/i);
  if(m) return {kind:'member', ind:normInd(m[1]), indDisp:m[1].trim(), cls:normClass(m[2]), clsDisp:m[2].trim(), neg:false};
  return {kind:'prop', prop:t.toLowerCase(), disp:t, neg:/^not\s/i.test(t)};
}
function atomKey(a){
  if(a.kind==='member') return (a.neg?'¬':'')+a.ind+' :: '+a.cls;
  return a.neg ? '¬'+a.prop.replace(/^not\s+/,'') : a.prop;
}
function atomBase(k){ return k.replace(/^¬/,''); }

function parsePremises(text){
  return String(text||'').split('\n').map((raw,i)=>({raw, i})).filter(x=>x.raw.trim()).map(({raw},idx)=>{
    const src = (raw.match(/\[([^\]]+)\]/)||[])[1] || null;
    const t = normSpace(raw.replace(/\[[^\]]*\]/g,'')).replace(/[.;]+$/,'');
    const id = 'P'+(idx+1);
    let m;
    if((m = t.match(/^if\s+(.+?),?\s+then\s+(.+)$/i))) return {id, raw, src, type:'conditional', ante:parseAtom(m[1]), cons:parseAtom(m[2])};
    if((m = t.match(/^no\s+(.+?)\s+(?:is|are|can|may|must|should)\s+(.+)$/i))) return {id, raw, src, type:'universal', C:normClass(m[1]), P:normClass(m[2]), Cd:m[1], Pd:m[2], neg:true};
    if((m = t.match(/^(?:everything|anything|everyone|anyone)\s+(?:that|who|which)\s+(.+?)\s+(?:is|are|must|should|shall)\s+(.+)$/i))) return {id, raw, src, type:'universal', C:normClass(m[1]), P:normClass(m[2]), Cd:m[1], Pd:m[2], neg:false};
    if((m = t.match(/^(?:every|all|each|any)\s+(.+?)\s+(?:must|should|shall|are|is|have|has)\s+(?:(not)\s+)?(.+)$/i))) return {id, raw, src, type:'universal', C:normClass(m[1]), P:normClass(m[3]), Cd:m[1], Pd:m[3], neg:!!m[2]};
    return {id, raw, src, type:'fact', atom:parseAtom(t)};
  });
}

function deduce(premText, goalText){
  const prem = parsePremises(premText);
  const facts = new Map(); // key -> {atom display, why}
  const disp = {};
  prem.filter(p=>p.type==='fact').forEach(p=>{ const k=atomKey(p.atom); if(p.atom.kind==='member') disp[p.atom.ind]=p.atom.indDisp; if(!facts.has(k)) facts.set(k,{key:k, why:{premise:p.id}}); });
  const universals = prem.filter(p=>p.type==='universal');
  const conds = prem.filter(p=>p.type==='conditional');
  let changed = true, guard = 0;
  while(changed && guard++<200){
    changed = false;
    universals.forEach(r=>{
      [...facts.keys()].forEach(k=>{
        if(k.startsWith('¬')) return;
        const [ind, cls] = k.split(' :: ');
        if(cls===undefined || cls!==r.C) return;
        const nk = (r.neg?'¬':'')+ind+' :: '+r.P;
        if(!facts.has(nk)){ facts.set(nk,{key:nk, why:{rule:r.id, from:[k], name:'universal instantiation + modus ponens'}}); changed = true; }
      });
    });
    conds.forEach(r=>{
      const ak = atomKey(r.ante), ck = atomKey(r.cons);
      if(facts.has(ak) && !facts.has(ck)){ facts.set(ck,{key:ck, why:{rule:r.id, from:[ak], name:'modus ponens'}}); changed = true; }
      const notC = ck.startsWith('¬') ? atomBase(ck) : '¬'+ck;
      const notA = ak.startsWith('¬') ? atomBase(ak) : '¬'+ak;
      if(facts.has(notC) && !facts.has(notA)){ facts.set(notA,{key:notA, why:{rule:r.id, from:[notC], name:'modus tollens'}}); changed = true; }
    });
  }
  const inconsistencies = [];
  facts.forEach((v,k)=>{ if(k.startsWith('¬') && facts.has(atomBase(k))) inconsistencies.push(atomBase(k)); });
  const explain = (k, seen=new Set()) => {
    if(seen.has(k)) return [];
    seen.add(k);
    const f = facts.get(k); if(!f) return [];
    if(f.why.premise) return [];
    return [...f.why.from.flatMap(x=>explain(x,seen)), {key:k, rule:f.why.rule, from:f.why.from, name:f.why.name}];
  };
  const derived = [...facts.values()].filter(f=>!f.why.premise);
  let goal = null;
  if(goalText && goalText.trim()){
    const a = parseAtom(goalText);
    const k = atomKey(a);
    const opp = k.startsWith('¬') ? atomBase(k) : '¬'+k;
    goal = {text:goalText.trim(), key:k, atom:a};
    const used = key => { const out = new Set(); const walk = (x, seen=new Set()) => { if(seen.has(x)) return; seen.add(x); const f = facts.get(x); if(!f) return; if(f.why.premise){ out.add(f.why.premise); return; } out.add(f.why.rule); f.why.from.forEach(y=>walk(y,seen)); }; walk(key); return [...out].sort((a,b)=>parseInt(a.slice(1))-parseInt(b.slice(1))); };
    if(facts.has(k)){ goal.verdict = facts.get(k).why.premise ? 'premise' : 'valid'; goal.chain = explain(k); goal.used = used(k); }
    else if(facts.has(opp)){ goal.verdict = 'refuted'; goal.chain = explain(opp); }
    else {
      goal.verdict = 'not-derivable';
      goal.missing = [];
      if(a.kind==='member'){
        universals.filter(r=>r.P===a.cls && r.neg===a.neg).forEach(r=>goal.missing.push(`${a.indDisp} is a ${normSpace(r.Cd)}`));
        const known = [...facts.keys()].filter(x=>!x.startsWith('¬') && x.startsWith(a.ind+' :: ')).map(x=>x.split(' :: ')[1]);
        known.slice(0,2).forEach(cls=>goal.missing.push(`Every ${cls} is ${a.clsDisp.replace(/^(?:is|are|must)\s+/i,'')}`));
        const ac = universals.find(r=>r.C===a.cls && facts.has(a.ind+' :: '+r.P));
        if(ac) goal.fallacy = `Knowing that ${a.indDisp} is "${normSpace(ac.Pd)}" does not show it is "${a.clsDisp}". ${ac.id} only runs the other way. Concluding it would affirm the consequent.`;
      } else {
        conds.filter(r=>atomKey(r.cons)===k).forEach(r=>goal.missing.push(r.ante.kind==='member'?`${r.ante.indDisp} ${r.ante.neg?'is not':'is'} ${r.ante.clsDisp}`:r.ante.disp));
      }
      goal.missing = [...new Set(goal.missing)].slice(0,4);
    }
  }
  const pretty = k => { const neg = k.startsWith('¬'); const b = atomBase(k); const [ind, cls] = b.split(' :: '); if(cls===undefined) return (neg?'NOT ':'')+b; return `${disp[ind]||ind} ${neg?'is not':'→'} ${cls}`; };
  return {prem, facts, derived, inconsistencies, goal, pretty};
}

/* ---------- Abductive (analysis of competing hypotheses) ---------- */
function scoreACH(p){
  const res = p.hypotheses.map(h=>{
    let I=0, C=0, N=0;
    p.evidence.forEach(e=>{ const r = (p.ratings||{})[h.id+'|'+e.id] || 'N'; if(r==='I') I++; else if(r==='C') C++; else N++; });
    return {h, I, C, N, coverage: p.evidence.length ? C/p.evidence.length : 0};
  }).sort((a,b)=> a.I-b.I || b.C-a.C);
  const nonDiagnostic = p.evidence.filter(e=>{ const set = new Set(p.hypotheses.map(h=>(p.ratings||{})[h.id+'|'+e.id]||'N')); return p.hypotheses.length>1 && set.size===1; }).map(e=>e.id);
  return {ranked:res, nonDiagnostic, tie: res.length>1 && res[0].I===res[1].I && res[0].C===res[1].C};
}

/* ---------- Demo case (fictional) ---------- */
function demoCSV(){
  const a=['Anchor','Basalt','Cormorant','Driftline','Ebbtide','Fathom','Gull','Halyard','Isobar','Jetty','Keel','Leeward','Mooring','Nautilus','Orca','Pilot','Quayside','Rudder','Saltmarsh','Tidewater'];
  const b=['Marine Ltd','Freight LLC'];
  const sectors=['dredging','freight','construction','consulting'];
  const rows=[]; const recent=[];
  for(let i=0;i<40;i++){
    const year = 2016 + (i*7)%9;
    rows.push({company:a[i%20]+' '+b[Math.floor(i/20)], sector:sectors[i%4], incorporated_year:year, annual_return_filed:'yes'});
    if(year>=2023) recent.push(i);
  }
  recent.slice(0,7).forEach(i=>rows[i].annual_return_filed='no');
  rows[13].annual_return_filed='no';
  return 'company,sector,incorporated_year,annual_return_filed\n'+rows.map(r=>[r.company,r.sector,r.incorporated_year,r.annual_return_filed].join(',')).join('\n');
}

const DEMO_EVIDENCE = [
  {title:'Harbor Committee minutes, 14 March 2024', kind:'text', source:'port-calder-council.example/minutes/2024-03-14', published:'2024-03-18',
   content:`FICTIONAL TRAINING MATERIAL. On 14 March 2024 the Port Calder Harbor Committee awarded the dredging contract to Meridian Freight Holdings Ltd. Councillor Arin Delacroix chaired the Port Calder Harbor Committee. Meridian Freight Holdings Ltd is registered at 18 Quay Street, Port Calder. Lena Vossberg, director of Meridian Freight Holdings Ltd, signed the contract on 2 April 2024. The contract value was USD 4.2 million.`},
  {title:'Corporate registry extract: Meridian Freight Holdings Ltd', kind:'text', source:'registry-a.example/company/MFH-2024-0193', published:'2024-06-01',
   content:`FICTIONAL TRAINING MATERIAL. Meridian Freight Holdings Ltd was incorporated on 9 January 2024. Meridian Freight Holdings Ltd is registered at 4 Lantern Row, Hollis Bay. Lena Vossberg is director of Meridian Freight Holdings Ltd. Kestrel Advisory LLC is a shareholder of Meridian Freight Holdings Ltd. Meridian Freight Holdings Ltd lists the contact domain meridianfreight.example.`},
  {title:'Contractor payment disclosure, Q2 2024', kind:'text', source:'port-calder-council.example/disclosures/q2-2024.pdf', published:'2024-07-15',
   content:`FICTIONAL TRAINING MATERIAL. On 22 May 2024 Meridian Freight Holdings Ltd paid Kestrel Advisory LLC USD 310,000 for consulting services. Arin Delacroix is director of Kestrel Advisory LLC. Kestrel Advisory LLC was incorporated on 3 November 2023 in Hollis Bay. Kestrel Advisory LLC uses the website kestrel-advisory.example.`},
  {title:'Registry sample: harbor contractors 2016 to 2024', kind:'csv', source:'registry-a.example/exports/sample-40.csv', published:'2024-08-01', content: null},
];
const DEMO_PREMISES = `Every company in Registry A must file an annual return.
Meridian Freight Holdings Ltd is a company in Registry A. [E2]
Everything that must file an annual return is subject to registrar audit.
If a councillor directs a payee of a contractor then a conflict-of-interest review is required.`;

globalThis.VesicaEngine = {splitSentences, analyze, parseCSV, tableOf, induce, wilson, deduce, scoreACH, demoCSV, isStructured, DEMO_EVIDENCE, DEMO_PREMISES, GRAPH_TYPES};
