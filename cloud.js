/* Oshy Labs Redact: saved cases for signed-in teams (Supabase, London).
   Without sign-in the app keeps working entirely in the browser. */
(function(){
const SB_URL = 'https://amywbqwjxvclkocdavhj.supabase.co';
const SB_KEY = 'sb_publishable_pqfhqgyBh7QxVAfda8_G-g_v1PP52zq'; // publishable key, safe in the browser; access is enforced by row level security
const R = window.__R; if(!R) return;
const {$, esc, toast} = R;
const BASE = location.pathname.indexOf('/redact')===0 ? '/redact/' : '/';
const BUCKET = 'case-files';

const C = { sb:null, user:null, orgs:[], org:null, roles:[], cases:[], caseRow:null, loading:false, saveTimers:{} };
window.__cloudState = C;

// ---------- UI scaffolding ----------
// Styles live in app.css (Register design system)

const who = document.querySelector('.who');
const authBox = document.createElement('div'); authBox.id='authBox';
authBox.innerHTML = '<button class="b" id="signInBtn">Sign in for saved cases</button>';
who.parentNode.insertBefore(authBox, who.nextSibling);

const nav = $('nav');
const casesBtn = document.createElement('button'); casesBtn.dataset.v='cases'; casesBtn.textContent='Cases'; casesBtn.className='hidden';
nav.insertBefore(casesBtn, nav.firstChild);
casesBtn.onclick = ()=>{ showCases(); };

const main = document.querySelector('main');
const sec = document.createElement('section'); sec.id='v-cases'; sec.className='hidden';
sec.innerHTML = `
<div class="card" id="wsCard"></div>
<div class="card">
  <div class="row"><h2 style="margin:0">Cases</h2><span class="muted small" id="caseCount"></span>
    <select id="caseFilter" style="margin-left:auto" aria-label="Show cases"><option value="open">Open</option><option value="all">All</option><option value="released">Released</option></select></div>
  <table style="margin-top:10px"><thead><tr><th>Reference</th><th>Type</th><th>Requester</th><th>Received</th><th>Statutory clock</th><th>Status</th><th>Documents</th><th></th></tr></thead><tbody id="caseRows"></tbody></table>
</div>
<div class="card" id="newCaseCard">
  <h2>New case</h2>
  <div class="row">
    <label>Reference <input id="ncRef" placeholder="SAR-2027-0142" size="16"></label>
    <label>Type <select id="ncType"><option>SAR</option><option>FOI</option><option>EIR</option><option>Legal</option><option>Other</option></select></label>
    <label>Requester <input id="ncReq" placeholder="Name or reference" size="18"></label>
    <label>Received <input type="date" id="ncRecv"></label>
    <span class="small muted" id="ncDue"></span>
    <button class="b p" id="ncAdd">Create case</button>
  </div>
</div>
<div class="card hidden" id="apiCard">
  <h2>Integrations</h2>
  <p class="small">Let your case management, records or legal system send documents into Redact and collect the released copy. <a href="${BASE}api-docs.html" target="_blank" rel="noopener">API reference</a></p>
  <div id="apiKeys" class="small"></div>
  <div class="row" style="margin-top:10px"><input id="akName" aria-label="System name" placeholder="Which system, e.g. Civica APP" size="28"><button class="b" id="akAdd">Create API key</button></div>
  <div id="akOut" class="notice hidden"></div>
</div>
<div class="card hidden" id="teamCard">
  <h2>Team</h2>
  <div id="teamRows" class="small"></div>
  <div class="row" style="margin-top:10px">
    <input id="tmEmail" type="email" aria-label="Colleague email" placeholder="colleague@council.gov.uk" size="28">
    <select id="tmRole" aria-label="Role"><option value="redactor">Redaction officer</option><option value="approver">Approver</option><option value="auditor">Auditor (read only)</option><option value="admin">Admin</option></select>
    <button class="b" id="tmAdd">Add to team</button>
    <span class="small muted">They must sign in once before you can add them.</span>
  </div>
</div>`;
main.insertBefore(sec, main.firstChild);

const banner = document.createElement('div'); banner.id='caseBanner'; banner.className='hidden';
$('v-intake').insertBefore(banner, $('v-intake').firstChild);

// ---------- helpers ----------
const TYPE_TO_LOCAL = {SAR:'SAR', FOI:'FOI', EIR:'FOI', Legal:'Legal disclosure', Other:'Information governance'};
const DB_TO_LOCAL = {new:'In review', in_review:'In review', submitted:'Awaiting approval', approved:'Approved', returned:'Returned', released:'Released'};
const iso = d=>d.toISOString().slice(0,10);
function addWorkingDays(date, n){ const d=new Date(date); let k=0; while(k<n){ d.setDate(d.getDate()+1); const w=d.getDay(); if(w!==0&&w!==6) k++; } return d; }
function dueFor(type, received){
  const r = new Date(received+'T12:00:00');
  if(type==='SAR'){ const d=new Date(r); d.setMonth(d.getMonth()+1); return iso(d); }
  if(type==='FOI'||type==='EIR') return iso(addWorkingDays(r,20));
  return null;
}
function daysLeft(due){ if(!due) return null; const t=new Date(); t.setHours(12,0,0,0); return Math.round((new Date(due+'T12:00:00')-t)/86400000); }
// Statutory clock: share of the response period used, with today's position
function clockHTML(c){
  if(!c.due_on) return '<span class="muted">No statutory deadline</span>';
  const done=['released','closed'].includes(c.status);
  const r=new Date(c.received_on+'T12:00:00'), d=new Date(c.due_on+'T12:00:00'), t=new Date(); t.setHours(12,0,0,0);
  const pct=Math.max(0,Math.min(100,Math.round((t-r)/(d-r||1)*100)));
  const dl=daysLeft(c.due_on); const cls=done?'done':dl<0?'over':dl<=5?'soon':'';
  const label=done?'Released':dl<0?Math.abs(dl)+' days overdue':dl===0?'Due today':dl+' days left';
  return `<div class="clock ${cls}" role="img" aria-label="${esc(label)}, due ${new Date(c.due_on+'T12:00:00').toLocaleDateString('en-GB')}"><i style="width:${pct}%"></i></div>
  <div class="clock-meta"><span>${r.toLocaleDateString('en-GB',{day:'numeric',month:'short'})}</span><span class="${cls==='over'?'due-over':cls==='soon'?'due-soon':''}">${esc(label)}</span><span>${d.toLocaleDateString('en-GB',{day:'numeric',month:'short'})}</span></div>`;
}
function fail(e){ const m=(e&&(e.message||e.error_description))||String(e); toast(m); console.error(e); return false; }
function myName(){ return (C.user && (C.user.email||'')).split('@')[0].replace(/[._]/g,' ').replace(/\b\w/g,c=>c.toUpperCase()) || 'Officer'; }

// ---------- load library and session ----------
function loadLib(){ return new Promise((res,rej)=>{ if(window.supabase) return res(); const s=document.createElement('script'); s.src=BASE+'vendor/supabase.min.js'; s.onload=res; s.onerror=()=>rej(new Error('Could not load sign-in library')); document.head.appendChild(s); }); }

async function init(){
  await loadLib();
  C.sb = window.supabase.createClient(SB_URL, SB_KEY, {auth:{persistSession:true, detectSessionInUrl:true, flowType:'implicit'}});
  C.sb.auth.onAuthStateChange((ev, session)=>{ if(ev==='SIGNED_OUT'){ location.reload(); } else if(session && (!C.user || C.user.id!==session.user.id)){ C.user=session.user; afterSignIn(); } });
  const sib=$('signInBtn'); if(sib) sib.onclick = openSignIn;
  const { data:{ session } } = await C.sb.auth.getSession();
  if(session && (!C.user || C.user.id!==session.user.id)){ C.user=session.user; await afterSignIn(); }
}

function openSignIn(){
  const p=document.createElement('div'); p.id='signPanel';
  p.innerHTML=`<div class="card" role="dialog" aria-modal="true" aria-labelledby="siH"><h2 id="siH">Sign in to saved cases</h2>
  <p class="small">Enter your work email. We'll send you a sign-in link. No password needed.</p>
  <div class="row"><input type="email" id="siEmail" aria-label="Work email" placeholder="name@council.gov.uk" style="flex:1" autocomplete="email"><button class="b p" id="siGo">Send link</button></div>
  <p class="small muted" id="siMsg"></p><div class="row"><button class="b" id="siClose" style="margin-left:auto">Close</button></div></div>`;
  document.body.appendChild(p);
  $('siEmail').focus();
  $('siClose').onclick=()=>p.remove();
  $('siGo').onclick=async()=>{
    const email=$('siEmail').value.trim(); if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ $('siMsg').textContent='Enter a valid email address.'; return; }
    $('siGo').disabled=true; $('siMsg').textContent='Sending...';
    const { error } = await C.sb.auth.signInWithOtp({ email, options:{ emailRedirectTo: location.origin+location.pathname } });
    $('siGo').disabled=false;
    $('siMsg').textContent = error ? ('Could not send the link: '+error.message) : 'Check your inbox for the sign-in link from Supabase. You can close this window.';
  };
}

async function afterSignIn(){
  authBox.innerHTML = `<span class="small">${esc(C.user.email)}</span> <button class="b" id="signOutBtn">Sign out</button>`;
  $('signOutBtn').onclick = async()=>{ await C.sb.auth.signOut(); };
  casesBtn.classList.remove('hidden');
  await loadMembership();
  showCases();
}

async function loadMembership(){
  const { data, error } = await C.sb.from('members').select('org_id, role, organisations(name)').eq('user_id', C.user.id);
  if(error) return fail(error);
  C.roles = (data||[]).map(r=>r.role);
  C.org = data && data.length ? {id:data[0].org_id, name:(data[0].organisations||{}).name||'Workspace'} : null;
  // Role picker shows only roles this person holds
  const sel=$('role'); const nm=myName();
  const opts=[];
  if(C.roles.includes('redactor')||C.roles.includes('admin')) opts.push(['Redactor|'+nm, nm+' (Redaction officer)']);
  if(C.roles.includes('approver')||C.roles.includes('admin')) opts.push(['Approver|'+nm, nm+' (Approver)']);
  if(C.roles.includes('admin')) opts.push(['Admin|'+nm, nm+' (Admin)']);
  if(C.roles.includes('auditor')&&!opts.length) opts.push(['Auditor|'+nm, nm+' (Auditor)']);
  if(opts.length) sel.innerHTML = opts.map(o=>`<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('');
}

// ---------- cases view ----------
function showCases(){
  document.querySelectorAll('main>section').forEach(s=>s.classList.add('hidden')); sec.classList.remove('hidden');
  document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('on', b.dataset.v==='cases'));
  renderWorkspace();
}

function renderWorkspace(){
  const W=$('wsCard');
  if(!C.org){
    W.innerHTML=`<h2>Set up your team workspace</h2><p class="small">You're signed in as ${esc(C.user.email)}. Create a workspace for your council or team. You'll be its admin and can add colleagues.</p>
    <div class="row"><input id="wsName" aria-label="Workspace name" placeholder="e.g. Manchester City Council, Information Governance" size="44"><button class="b p" id="wsGo">Create workspace</button></div>`;
    $('newCaseCard').classList.add('hidden'); $('teamCard').classList.add('hidden'); $('caseRows').innerHTML='';
    $('wsGo').onclick=async()=>{ const n=$('wsName').value.trim(); if(!n) return toast('Enter a name');
      const { error } = await C.sb.rpc('create_workspace', { p_name:n }); if(error) return fail(error);
      toast('Workspace created'); await loadMembership(); renderWorkspace(); };
    return;
  }
  W.innerHTML=`<div class="row"><h2 style="margin:0">${esc(C.org.name)}</h2><span class="small muted">Your roles: ${esc(C.roles.join(', '))}</span></div>`;
  $('newCaseCard').classList.toggle('hidden', !(C.roles.includes('redactor')||C.roles.includes('admin')));
  $('teamCard').classList.toggle('hidden', !C.roles.includes('admin'));
  $('apiCard').classList.toggle('hidden', !C.roles.includes('admin'));
  if(!$('ncRecv').value) $('ncRecv').value = iso(new Date());
  updDue();
  loadCases(); if(C.roles.includes('admin')){ loadTeam(); loadKeys(); }
}

function updDue(){ const d=dueFor($('ncType').value,$('ncRecv').value||iso(new Date())); $('ncDue').textContent = d ? 'Due '+new Date(d+'T12:00:00').toLocaleDateString('en-GB') : 'No statutory deadline'; }
$('ncType').onchange=updDue; $('ncRecv').onchange=updDue; $('caseFilter').onchange=()=>renderCases();

$('ncAdd').onclick = async()=>{
  const ref=$('ncRef').value.trim(); if(!ref) return toast('Enter a case reference');
  const type=$('ncType').value, recv=$('ncRecv').value||iso(new Date());
  const row={ org_id:C.org.id, reference:ref, request_type:type, requester:$('ncReq').value.trim()||null, received_on:recv, due_on:dueFor(type,recv) };
  const { data, error } = await C.sb.from('cases').insert(row).select().single(); if(error) return fail(error);
  await audit({case_id:data.id}, 'case.created', ref+' ('+type+')');
  $('ncRef').value=''; $('ncReq').value=''; toast('Case created'); await loadCases(); openCase(data.id);
};

async function loadCases(){
  const { data, error } = await C.sb.from('cases').select('*, documents(id,status)').eq('org_id', C.org.id).order('due_on', {ascending:true, nullsFirst:false});
  if(error) return fail(error);
  C.cases=data||[]; renderCases();
}

function renderCases(){
  const f=$('caseFilter').value;
  const rows=C.cases.filter(c=> f==='all' ? true : f==='released' ? (c.status==='released'||c.status==='closed') : !(c.status==='released'||c.status==='closed'));
  $('caseCount').textContent = rows.length+' shown';
  const overdue = C.cases.filter(c=>!['released','closed'].includes(c.status) && daysLeft(c.due_on)!==null && daysLeft(c.due_on)<0).length;
  if(overdue) $('caseCount').innerHTML = rows.length+' shown, <span class="due-over">'+overdue+' overdue</span>';
  $('caseRows').innerHTML = rows.map(c=>{
    const dl=daysLeft(c.due_on); const done=['released','closed'].includes(c.status);
    const dueTxt = '<div style="min-width:180px">'+clockHTML(c)+'</div>';
    const docs=c.documents||[]; const rel=docs.filter(d=>d.status==='released').length;
    return `<tr><td><b>${esc(c.reference)}</b></td><td>${esc(c.request_type)}</td><td>${esc(c.requester||'')}</td><td>${new Date(c.received_on+'T12:00:00').toLocaleDateString('en-GB')}</td><td>${dueTxt}</td><td>${R.pill(c.status.replace('_',' ').replace(/^\w/,x=>x.toUpperCase()))}</td><td>${docs.length}${docs.length?' <span class="small muted">('+rel+' released)</span>':''}</td><td><button class="b" data-case="${c.id}">Open</button></td></tr>`;
  }).join('') || '<tr><td colspan="8" class="muted">No cases yet. Create one below.</td></tr>';
  $('caseRows').querySelectorAll('[data-case]').forEach(b=>b.onclick=()=>openCase(b.dataset.case));
}

async function loadTeam(){
  const { data, error } = await C.sb.from('members').select('email, role, user_id').eq('org_id', C.org.id);
  if(error) return fail(error);
  const by={}; (data||[]).forEach(m=>{ (by[m.email||m.user_id]=by[m.email||m.user_id]||[]).push(m.role); });
  $('teamRows').innerHTML = Object.entries(by).map(([e,r])=>`<div>${esc(e)}: ${esc(r.join(', '))}</div>`).join('') || '<span class="muted">Just you so far.</span>';
}
$('tmAdd').onclick = async()=>{
  const email=$('tmEmail').value.trim(); if(!email) return toast('Enter an email');
  const { error } = await C.sb.rpc('add_member', { p_org:C.org.id, p_email:email, p_role:$('tmRole').value });
  if(error) return fail(error); toast('Added'); $('tmEmail').value=''; loadTeam();
};

async function loadKeys(){
  const { data, error } = await C.sb.from('api_keys').select('id,name,key_prefix,created_at,revoked_at').eq('org_id', C.org.id).order('created_at');
  if(error) return fail(error);
  $('apiKeys').innerHTML = (data||[]).map(k=>`<div class="row" style="gap:8px">${esc(k.name)} <code>${esc(k.key_prefix)}...</code> <span class="muted">${new Date(k.created_at).toLocaleDateString('en-GB')}</span> ${k.revoked_at?'<span class="muted">Revoked</span>':`<button class="b" data-revoke="${k.id}">Revoke</button>`}</div>`).join('') || '<span class="muted">No API keys yet.</span>';
  $('apiKeys').querySelectorAll('[data-revoke]').forEach(b=>b.onclick=async()=>{ if(!confirm('Revoke this key? Systems using it will stop working.')) return; const r=await C.sb.from('api_keys').update({revoked_at:new Date().toISOString()}).eq('id',b.dataset.revoke); if(r.error) return fail(r.error); await audit({}, 'api.key.revoked', b.dataset.revoke); loadKeys(); });
}
$('akAdd').onclick = async()=>{
  const name=$('akName').value.trim(); if(!name) return toast('Name the system this key is for');
  const A='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; const rnd=crypto.getRandomValues(new Uint8Array(40));
  const key='rk_'+Array.from(rnd,x=>A[x%A.length]).join('');
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))),b=>b.toString(16).padStart(2,'0')).join('');
  const r=await C.sb.from('api_keys').insert({ org_id:C.org.id, name, key_hash:hash, key_prefix:key.slice(0,9) });
  if(r.error) return fail(r.error);
  await audit({}, 'api.key.created', name);
  $('akOut').classList.remove('hidden');
  $('akOut').innerHTML=`<b>Copy this key now.</b> It is shown once and stored only as a fingerprint.<br><code style="user-select:all;word-break:break-all">${key}</code>`;
  $('akName').value=''; loadKeys();
};

// ---------- open a case: download its files, rebuild review state ----------
async function openCase(id){
  const c = C.cases.find(x=>x.id===id) || (await C.sb.from('cases').select('*').eq('id',id).single()).data;
  if(!c) return toast('Case not found');
  C.caseRow=c; C.loading=true;
  R.S.docs.length=0; R.S.current=null; R.S.audit.length=0;
  $('caseRef').value=c.reference; $('caseRef').disabled=true;
  $('reqType').value=TYPE_TO_LOCAL[c.request_type]||'FOI'; $('reqType').disabled=true; if(c.request_type==='SAR'&&!$('dataSubject').value&&c.requester) $('dataSubject').value=c.requester;
  const dl=daysLeft(c.due_on);
  banner.innerHTML=`<div class="row" style="justify-content:space-between;align-items:flex-start"><div><div class="small muted">${esc(c.request_type)} case</div><h2 style="margin:0">${esc(c.reference)}</h2><div>${c.requester?esc(c.requester):''}</div></div><button class="b" id="closeCase">Back to cases</button></div>
  <div style="max-width:560px;margin-top:var(--s3)">${clockHTML(c)}</div>
  <p class="small muted" style="margin:var(--s3) 0 0">Files added here are saved to this case in your team's private store in London.</p>`;
  banner.classList.remove('hidden');
  $('closeCase').onclick=()=>{ closeCase(); showCases(); };
  document.querySelector('#drop .small').textContent='Files added to an open case are stored in your team’s private area in London so colleagues can review and approve them. PDF, Word, Outlook (.msg), .eml, images and text.';
  R.show('intake');
  try{
    const { data:docs, error } = await C.sb.from('documents').select('*').eq('case_id', c.id).order('created_at');
    if(error) throw error;
    for(const row of docs||[]){
      if(!row.storage_path) continue;
      let blob, e2;
      if(row.storage_path.startsWith('db:')){
        const r2 = await C.sb.from('api_files').select('content,content_type').eq('id', row.storage_path.slice(3)).single();
        e2 = r2.error; if(!e2){ const hex=String(r2.data.content).replace(/^\\x/,''); const u=new Uint8Array(hex.length/2); for(let i=0;i<u.length;i++) u[i]=parseInt(hex.substr(i*2,2),16); blob=new Blob([u],{type:r2.data.content_type||''}); }
      } else { const r2 = await C.sb.storage.from(BUCKET).download(row.storage_path); blob=r2.data; e2=r2.error; }
      if(e2){ toast('Could not load '+row.file_name); continue; }
      const file = new File([blob], row.file_name, {type:blob.type});
      file.__cloudRow = row;
      const d = await R.ingest(file);
      d.cloud = { id:row.id, status:row.status };
      if(row.review && Array.isArray(row.review.hits)){ d.hits=row.review.hits; d.redactor=row.review.redactor||null; d.approver=row.review.approver||null; }
      d.status = DB_TO_LOCAL[row.status] || 'In review';
    }
    const { data:aud } = await C.sb.from('audit_log').select('*').eq('case_id', c.id).order('at');
    const docName = id=>{ const d=R.S.docs.find(x=>x.cloud&&x.cloud.id===id); return d?d.name:''; };
    R.S.audit.length=0;
    (aud||[]).forEach(a=>R.S.audit.push({t:new Date(a.at), user:(a.detail&&a.detail.user)||'', role:(a.detail&&a.detail.role)||'', doc:docName(a.document_id), action:a.action, detail:(a.detail&&a.detail.text)||''}));
  }catch(e){ fail(e); }
  C.loading=false;
  R.renderQueue(); R.refreshDocSel();
  if(c.status==='open'){ await C.sb.from('cases').update({status:'in_review'}).eq('id',c.id); }
}
function closeCase(){
  C.caseRow=null; banner.classList.add('hidden'); $('caseRef').disabled=false; $('reqType').disabled=false;
  R.S.docs.length=0; R.S.current=null; R.renderQueue(); R.refreshDocSel();
  document.querySelector('#drop .small').textContent='PDF (text or scanned), Word (.docx), Outlook (.msg) and .eml emails, images (PNG, JPG) and text. Bulk upload supported. Files are processed in this browser and are not uploaded anywhere.';
  loadCases();
}

// ---------- persistence ----------
async function audit(ids, action, text){
  if(!C.org) return;
  const u=R.me();
  const row={ org_id:C.org.id, case_id:ids.case_id|| (C.caseRow&&C.caseRow.id) || null, document_id:ids.document_id||null, action, detail:{ text, user:u.name, role:u.role, email:C.user.email } };
  const { error } = await C.sb.from('audit_log').insert(row); if(error) console.warn('audit', error.message);
}
function reviewOf(d){ return { hits:d.hits, redactor:d.redactor||d._cloudRedactor||null, approver:d.approver||d._cloudApprover||null }; }
function cancelSave(d){ clearTimeout(C.saveTimers[d.id]); }
function scheduleSave(d){
  if(!d||!d.cloud) return; clearTimeout(C.saveTimers[d.id]);
  C.saveTimers[d.id]=setTimeout(async()=>{ const { error } = await C.sb.from('documents').update({ review:reviewOf(d) }).eq('id', d.cloud.id); if(error) console.warn('save', error.message); }, 800);
}

const cloud = {
  log(doc, action, detail){
    if(!C.user || !C.caseRow || C.loading) return;
    if(action==='Session started'||action==='User switched'||action==='Received') return;
    audit({document_id:doc&&doc.cloud?doc.cloud.id:null}, action, detail);
    if(doc && doc.cloud && /Redaction|Bulk accept|Redact all|AI review|Manual|Rules re-run/i.test(action)) scheduleSave(doc);
  },
  async ingested(doc, file){
    if(!C.user || !C.caseRow || file.__cloudRow) return;
    const path = C.org.id+'/'+C.caseRow.id+'/'+(crypto.randomUUID?crypto.randomUUID():Date.now())+'/'+file.name.replace(/[^\w.\- ]+/g,'_');
    const up = await C.sb.storage.from(BUCKET).upload(path, file, { contentType:file.type||'application/octet-stream', upsert:false });
    if(up.error){ fail(up.error); doc.step='Not saved to case'; return; }
    const { data, error } = await C.sb.from('documents').insert({ case_id:C.caseRow.id, org_id:C.org.id, file_name:file.name, storage_path:path, page_count:doc.pages.length, status:'in_review', review:reviewOf(doc) }).select().single();
    if(error){ fail(error); return; }
    doc.cloud = { id:data.id, status:'in_review' };
    await audit({document_id:data.id}, 'document.added', file.name+', '+doc.pages.length+' page(s), '+doc.hits.length+' proposals');
  },
  async submit(d){
    if(!C.user || !d.cloud) return true;
    const uid=C.user.id;
    const rows=d.hits.filter(h=>h.status!=='proposed').map(h=>({ document_id:d.cloud.id, org_id:C.org.id, page:h.page+1, bbox:{boxes:h.boxes}, matched_text:h.text, category:h.cat, exemption:h.code, source:(h.source==='ai'?'ai':(h.source==='manual'||h.source==='find')?'manual':'rule'), status:h.status, decided_by:uid, decided_at:new Date().toISOString() }));
    let r = await C.sb.from('redactions').delete().eq('document_id', d.cloud.id); if(r.error) return fail(r.error);
    if(rows.length){ r = await C.sb.from('redactions').insert(rows); if(r.error) return fail(r.error); }
    cancelSave(d); d._cloudRedactor = R.me().name;
    const rev = reviewOf(d); rev.redactor = R.me().name;
    r = await C.sb.from('documents').update({ status:'submitted', submitted_by:uid, submitted_at:new Date().toISOString(), review:rev }).eq('id', d.cloud.id);
    if(r.error) return fail(r.error);
    d.cloud.status='submitted';
    await C.sb.from('cases').update({ status:'awaiting_approval' }).eq('id', C.caseRow.id);
    return true;
  },
  async approve(d){
    if(!C.user || !d.cloud) return true;
    const r = await C.sb.from('approvals').insert({ document_id:d.cloud.id, org_id:C.org.id, decision:'approved' });
    if(r.error) return fail(r.error);
    d.cloud.status='approved'; cancelSave(d); d._cloudApprover=R.me().name;
    const rev=reviewOf(d); rev.approver=R.me().name; await C.sb.from('documents').update({ review:rev }).eq('id', d.cloud.id);
    return true;
  },
  async ret(d, why){
    if(!C.user || !d.cloud) return true;
    const r = await C.sb.from('approvals').insert({ document_id:d.cloud.id, org_id:C.org.id, decision:'returned', comment:why });
    if(r.error) return fail(r.error);
    d.cloud.status='returned'; await C.sb.from('cases').update({ status:'in_review' }).eq('id', C.caseRow.id);
    return true;
  },
  async canRelease(d){
    if(!C.user || !d.cloud) return true;
    const { data, error } = await C.sb.from('documents').select('status').eq('id', d.cloud.id).single();
    if(error) return fail(error);
    if(data.status!=='approved'){ toast('Release blocked: this document has not been approved by a second officer.'); return false; }
    return true;
  },
  async released(d){
    if(!C.user || !d.cloud) return;
    const r = await C.sb.from('documents').update({ status:'released' }).eq('id', d.cloud.id);
    if(r.error){ fail(r.error); return; }
    d.cloud.status='released';
    if(d.output){
      let hex='\\x'; const b=d.output; const H='0123456789abcdef'; const parts=[]; for(let i=0;i<b.length;i++){ parts.push(H[b[i]>>4]+H[b[i]&15]); } hex+=parts.join('');
      const acc=d.hits.filter(h=>h.status==='accepted');
      const rows=[['Case','Document','Page','Category','Exemption','Detected by','Redactor','Approver']].concat(acc.map(h=>[d.caseRef,d.name,h.page+1,h.cat,h.code,h.rule,d.redactor||'',d.approver||'']));
      const csv=rows.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');
      const ins = await C.sb.from('releases').insert({ document_id:d.cloud.id, org_id:C.org.id, pdf:hex, schedule_csv:csv, redaction_count:acc.length });
      if(ins.error) console.warn('release store', ins.error.message);
    }
    const { data } = await C.sb.from('documents').select('status').eq('case_id', C.caseRow.id);
    if(data && data.length && data.every(x=>x.status==='released')) await C.sb.from('cases').update({ status:'released' }).eq('id', C.caseRow.id);
  }
};
window.__cloud = cloud;

init().catch(e=>{ console.warn('Saved cases unavailable', e); authBox.innerHTML=''; });
})();
