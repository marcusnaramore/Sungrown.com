// Sungrown Account Representative Academy — signed-in staff portal.
// All lesson content comes from /api/academy/* after sign-in; nothing is bundled here.
const app=document.getElementById('app'),nav=document.getElementById('nav'),notice=document.getElementById('notice');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let me=null,cat=null;

async function api(path,opts={}){
 const init={credentials:'same-origin',headers:{}};
 if(opts.body!==undefined){init.method='POST';init.headers['content-type']='application/json';init.headers['x-csrf-token']=me?.csrf||'';init.body=JSON.stringify(opts.body);}
 const r=await fetch(path,init);let data={};try{data=await r.json();}catch{}
 if(!r.ok)throw Object.assign(new Error(data.error||'Request failed.'),{status:r.status});
 return data;
}
function flash(msg,err=false){notice.textContent=msg;notice.classList.toggle('err',err);notice.classList.remove('hidden');clearTimeout(flash.t);flash.t=setTimeout(()=>notice.classList.add('hidden'),6000);}

// Lesson HTML comes from the leadership upload; keep only safe markup.
const OK_TAGS=new Set(['P','H2','H3','UL','OL','LI','STRONG','EM','B','I','A','BR','DIV','TABLE','THEAD','TBODY','TR','TH','TD','SPAN']);
function safe(html){
 const doc=new DOMParser().parseFromString(`<div>${html||''}</div>`,'text/html'),root=doc.body.firstChild;
 (function walk(el){for(const c of [...el.children]){if(!OK_TAGS.has(c.tagName)){c.replaceWith(...c.childNodes);walk(el);return;}
  for(const a of [...c.attributes]){const n=a.name.toLowerCase();if(n==='href'&&c.tagName==='A'){if(!/^(https:\/\/|#\/)/.test(a.value))c.removeAttribute('href');}else if(n!=='class')c.removeAttribute(a.name);}
  if(c.tagName==='A'&&/^https:/.test(c.getAttribute('href')||'')){c.setAttribute('target','_blank');c.setAttribute('rel','noopener');}
  walk(c);}})(root);
 return root.innerHTML;
}

// ---------- progress model ----------
const P=id=>cat?.progress?.[id]||{};
function state(id){
 const it=cat.items[id]||{},p=P(id);
 const quizOk=!it.quiz||!!p.quiz?.passed;
 const needsSub=!!it.hasSubmission;
 const reviewed=p.review?.status;
 const done=quizOk&&(!needsSub||reviewed==='pass');
 return {it,p,quizOk,needsSub,reviewed,done};
}
function chips(id,progress){
 const it=cat.items[id]||{},p=progress||P(id),out=[];
 if(it.quiz)out.push(p.quiz?.passed?`<span class="chip ok">Quiz ${p.quiz.best}/${p.quiz.total}</span>`:p.quiz?`<span class="chip warn">Quiz ${p.quiz.best}/${p.quiz.total}</span>`:'<span class="chip todo">Quiz</span>');
 if(it.hasSubmission){
  const r=p.review?.status;
  out.push(r==='pass'?'<span class="chip ok">Passed</span>':r==='try-again'?'<span class="chip warn">Try again</span>':p.submission?'<span class="chip">Submitted</span>':'<span class="chip todo">Submission</span>');
 }
 if(it.kind==='cg'){const r=p.review?.status;out.push(r?`<span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:'<span class="chip todo">Readiness call</span>');}
 return out.length?`<div class="chips">${out.join('')}</div>`:'';
}
const READY={'ready':'Ready','ready-coaching':'Ready with focused coaching','not-yet':'Not yet'};
function stdProgress(std,progress){
 const ids=std.lessons;let done=0;
 for(const id of ids){const it=cat.items[id]||{},p=progress?.[id]||{};const quizOk=!it.quiz||!!p.quiz?.passed;if(quizOk&&(!it.hasSubmission||p.review?.status==='pass'))done++;}
 return {done,total:ids.length};
}
const num=id=>/^\d-\d+$/.test(id)?id:'';
const titleOf=id=>cat.items[id]?.title||id;

// ---------- navigation ----------
function renderNav(){
 const h=location.hash||'#/';
 const links=[['#/','Home'],...(me.manager?[['#/team','Team'],['#/open-items','Open items']]:[]),...(me.lead?[['#/upload','Content']]:[])];
 nav.innerHTML=links.map(([href,t])=>`<a href="${href}"${(href==='#/'?h==='#/'||h==='':h.startsWith(href))?' aria-current="page"':''}>${t}</a>`).join('')+`<span class="who">${esc(me.name||me.email)}</span><button type="button" id="logout">Sign out</button>`;
 document.getElementById('logout').onclick=async()=>{try{await api('/api/returns/logout',{body:{}});}catch{}location.href='/academy/';};
}

// ---------- views ----------
function home(){
 const m=cat.meta;
 if(!m){app.innerHTML=`<section class="section"><h1>The Academy is almost ready</h1><p class="lede">Lessons haven't been loaded yet.${me.lead?' Upload the content file on the <a href="#/upload">Content</a> page.':' Check back soon.'}</p></section>`;return;}
 let done=0,total=0;for(const s of m.standards){const x=stdProgress(s,cat.progress);done+=x.done;total+=x.total;}
 const pct=total?Math.round(done/total*100):0;
 const first=(me.name||'').split(/[ ·]/)[0];
 app.innerHTML=`
 <section class="hero"><span class="eyebrow">Account Representative Academy</span>
  <h1>${first?`Welcome, ${esc(first)}.`:'Welcome.'}</h1>
  <p>Six standards, one lesson at a time, practiced on your live accounts. Pass the quiz, turn in the exercise, and your manager signs off.</p>
  <div class="meter"><i style="width:${pct}%"></i></div><div class="meter-cap">${done} of ${total} lessons complete</div>
 </section>
 <section class="section"><h2>Start here</h2><p class="lede">Read these first. Flight School is your plan for the first 60 days.</p>
  <div class="items">${m.start.map(id=>`<a class="item" href="#/item/${id}"><div class="item-title">${esc(titleOf(id))}</div><p class="meta">${id==='flight-school'?'Days 1–60 and Earn Your Wings':'Orientation'}</p></a>`).join('')}</div></section>
 <section class="section"><h2>The six standards</h2><p class="lede">Each standard ends with a Completion Guide and a readiness call from your manager.</p>
  <div class="items">${m.standards.map(s=>{const x=stdProgress(s,cat.progress),r=P(s.cg).review?.status;return `<a class="item" href="#/standard/${s.n}"><div class="item-title"><span class="num">${s.n}</span>${esc(s.title)}</div><p>${esc(s.short)}</p><div class="chips"><span class="chip ${x.done===x.total?'ok':''}">${x.done} of ${x.total} lessons</span>${r?`<span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:''}</div></a>`;}).join('')}</div></section>`;
}

function standard(n){
 const s=cat.meta?.standards.find(x=>x.n===Number(n));if(!s)return notFound();
 const x=stdProgress(s,cat.progress);
 app.innerHTML=`
 <div class="crumb"><a href="#/">Academy</a> / Standard ${s.n}</div>
 <div class="lesson-head"><span class="num">Standard ${s.n}</span><h1>${esc(s.title)}</h1></div>
 <p class="lede">${esc(s.overview)}</p>
 <div class="meter meter-light"><i style="width:${x.total?Math.round(x.done/x.total*100):0}%"></i></div><p class="meta">${x.done} of ${x.total} lessons complete</p>
 <section class="section"><h2>Lessons</h2>
  <div class="items one">${s.lessons.map(id=>`<a class="item" href="#/item/${id}"><div class="row"><div class="item-title"><span class="num">${id}</span>${esc(titleOf(id))}</div>${chips(id)}</div></a>`).join('')}</div></section>
 ${s.guides.length?`<section class="section"><h2>Guides</h2><div class="items">${s.guides.map(id=>`<a class="item" href="#/item/${id}"><div class="item-title">${esc(titleOf(id))}</div><p class="meta">Reference</p></a>`).join('')}</div></section>`:''}
 <section class="section"><h2>Finish the standard</h2>
  <div class="items one"><a class="item" href="#/item/${s.cg}"><div class="row"><div class="item-title">${esc(titleOf(s.cg))}</div>${chips(s.cg)}</div><p>What passing looks like for each lesson, and your manager's readiness call.</p></a></div></section>`;
}

function seq(){const m=cat.meta,ids=[...m.start];for(const s of m.standards)ids.push(...s.lessons,...s.guides,s.cg);return ids;}

async function item(id){
 app.innerHTML='<p class="meta">Loading…</p>';
 const d=await api('/api/academy/item/'+encodeURIComponent(id));
 const it=d.item,std=cat.meta.standards.find(s=>s.n===it.standard);
 const order=seq(),i=order.indexOf(id),prev=order[i-1],next=order[i+1];
 const isLesson=/^\d-\d+$/.test(id),hasSub=cat.items[id]?.hasSubmission;
 app.innerHTML=`
 <div class="crumb"><a href="#/">Academy</a>${std?` / <a href="#/standard/${std.n}">Standard ${std.n}: ${esc(std.title)}</a>`:''}</div>
 <div class="lesson-head">${isLesson?`<span class="num">${id}</span>`:''}<h1>${esc(it.title)}</h1></div>
 <div class="layout">
  <article><div class="doc">${safe(it.html)}</div>
   ${d.quiz?`<section class="quiz" id="quiz"></section>`:''}
   <nav class="pager" aria-label="Lessons">${prev?`<a href="#/item/${prev}"><small>Previous</small>${esc((num(prev)?prev+' ':'')+titleOf(prev))}</a>`:'<span></span>'}${next?`<a href="#/item/${next}" style="text-align:right"><small>Next</small>${esc((num(next)?next+' ':'')+titleOf(next))}</a>`:''}</nav>
  </article>
  <aside class="side">
   ${isLesson?`<div class="panel"><h2>Your progress</h2><div id="mystatus"></div></div>`:''}
   ${hasSub?`<div class="panel" id="submission"></div>`:''}
   ${me.manager&&(d.facts.length||it.refs)?`<div class="panel"><h2>For managers</h2>
     ${d.facts.length?`<details class="mgr" open><summary>Facts to verify (${d.facts.length})</summary><ul>${d.facts.map(f=>`<li>${esc(f)}</li>`).join('')}</ul></details>`:''}
     ${it.refs?`<details class="mgr"><summary>Sources</summary><div class="doc" style="font-size:14px">${safe(it.refs)}</div></details>`:''}</div>`:''}
  </aside>
 </div>`;
 const progress=d.progress||{};
 const paintStatus=p=>{const el=document.getElementById('mystatus');if(el)el.innerHTML=chips(id,p)+(p.review?.note?`<div class="review ${p.review.status==='pass'?'ok':'warn'}"><strong>${esc(p.review.byName||'Manager')}:</strong> ${esc(p.review.note)}</div>`:'');};
 paintStatus(progress);
 if(d.quiz)quiz(id,d.quiz,progress,p=>{cat.progress[id]={...(cat.progress[id]||{}),...p};paintStatus(cat.progress[id]);});
 if(hasSub)submission(id,progress,p=>{cat.progress[id]=p;paintStatus(p);});
 app.focus({preventScroll:true});
}

function quiz(id,qs,progress,onSave){
 const el=document.getElementById('quiz'),prior=progress.quiz;
 el.innerHTML=`<h2>Quiz</h2><p class="meta">${qs.length} questions. Get ${Math.ceil(qs.length*.75)} right to pass. Open book, and you can retake it.${prior?` Best so far: ${prior.best}/${prior.total}.`:''}</p>
 <form id="qform">${qs.map((q,i)=>`<div class="q"><fieldset><legend>${i+1}. ${esc(q.q)}</legend>${q.options.map((o,j)=>`<label class="opt" data-q="${i}" data-o="${j}"><input type="radio" name="q${i}" value="${j}" required><span>${esc(o)}</span></label>`).join('')}<div class="why hidden" id="why${i}"></div></fieldset></div>`).join('')}
 <div class="btns"><button class="btn primary" type="submit">Check answers</button></div></form><div id="qresult"></div>`;
 const form=document.getElementById('qform');
 form.onsubmit=async e=>{e.preventDefault();const answers=qs.map((_,i)=>Number(form.elements['q'+i].value));
  const btn=form.querySelector('button');btn.disabled=true;
  try{const r=await api('/api/academy/quiz/'+id,{body:{answers}});
   r.results.forEach((x,i)=>{form.querySelectorAll(`.opt[data-q="${i}"]`).forEach(l=>{l.classList.remove('right','wrong');const o=Number(l.dataset.o);if(o===x.answer)l.classList.add('right');else if(o===answers[i])l.classList.add('wrong');});const w=document.getElementById('why'+i);w.classList.remove('hidden');w.innerHTML=`<strong>${x.correct?'Right.':'Not quite.'}</strong> ${esc(x.why)}`;});
   document.getElementById('qresult').innerHTML=`<div class="btns" style="align-items:center"><span class="score">${r.score}/${r.total}</span><span>${r.passed?'Passed. Nice work.':'Not passed yet. Review the explanations and try again.'}</span><button class="btn small" type="button" id="retake">Retake</button></div>`;
   document.getElementById('retake').onclick=()=>quiz(id,qs,{quiz:r.quiz},onSave);
   onSave({quiz:r.quiz});
  }catch(err){flash(err.message,true);btn.disabled=false;}
 };
}

function submission(id,progress,onSave){
 const el=document.getElementById('submission'),s=progress.submission,r=progress.review;
 el.innerHTML=`<h2>Your submission</h2><p class="meta">Turn in the work described under Employee submission. Add a note, a link to the doc, deck or Pipedrive record, or both.</p>
 ${s?`<div class="sub">${esc(s.note)}${s.link?`\n<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>`:''}</div><p class="meta">Sent ${new Date(s.at).toLocaleDateString()}${r?'':' · waiting on your manager'}</p>`:''}
 ${r?`<div class="review ${r.status==='pass'?'ok':'warn'}"><strong>${r.status==='pass'?'Passed':'Try again'}</strong>${r.note?`: ${esc(r.note)}`:''}<br><span class="meta">${esc(r.byName||r.by)} · ${new Date(r.at).toLocaleDateString()}</span></div>`:''}
 <form id="sform"><div class="field"><label class="label" for="snote">${s?'Resubmit':'Notes'}</label><textarea id="snote" maxlength="4000" placeholder="What you did, what happened, what's next"></textarea></div>
 <div class="field"><label class="label" for="slink">Link (optional)</label><input id="slink" type="url" placeholder="https://"></div>
 <div class="btns"><button class="btn" type="submit">${s?'Resubmit':'Submit'}</button></div></form>`;
 document.getElementById('sform').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/academy/submit/'+id,{body:{note:document.getElementById('snote').value,link:document.getElementById('slink').value}});flash('Submitted. Your manager will review it.');onSave(d.progress);submission(id,d.progress,onSave);}catch(err){flash(err.message,true);}};
}

async function team(){
 if(!me.manager)return notFound();
 app.innerHTML='<p class="meta">Loading team…</p>';
 const {team}=await api('/api/academy/team');const m=cat.meta;
 app.innerHTML=`<div class="lesson-head"><h1>Team progress</h1><p class="meta" style="margin-top:8px">Reps on the staff list. Open a rep to review submissions and make readiness calls.</p></div>
 ${team.length?`<div class="ac-table"><table class="grid-table"><thead><tr><th>Rep</th>${m.standards.map(s=>`<th title="${esc(s.title)}">S${s.n}</th>`).join('')}<th>Waiting on you</th><th>Last activity</th></tr></thead><tbody>
 ${team.map(t=>{const waiting=Object.entries(t.progress).filter(([,p])=>p.submission&&(!p.review||Date.parse(p.submission.at)>Date.parse(p.review.at))).length;const last=Object.values(t.progress).map(p=>p.updated).sort().at(-1);
  return `<tr><td><a href="#/team/${encodeURIComponent(t.email)}"><strong>${esc(t.name)}</strong></a><br><span class="meta">${esc(t.email)}</span></td>${m.standards.map(s=>{const x=stdProgress(s,t.progress),r=t.progress[s.cg]?.review?.status;return `<td class="n">${x.done}/${x.total}${r?`<br><span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:''}</td>`;}).join('')}<td class="n">${waiting?`<span class="chip warn">${waiting}</span>`:'—'}</td><td class="meta">${last?new Date(last).toLocaleDateString():'Not started'}</td></tr>`;}).join('')}
 </tbody></table></div>`:'<p class="lede">No one on the staff list has the rep role yet. Add reps to the staff list with role "rep".</p>'}`;
}

async function person(mail){
 if(!me.manager)return notFound();
 app.innerHTML='<p class="meta">Loading…</p>';
 const {person:pp,progress}=await api('/api/academy/team/'+encodeURIComponent(mail));const m=cat.meta;
 const row=id=>{const p=progress[id]||{},it=cat.items[id]||{},isCg=it.kind==='cg';const s=p.submission,r=p.review;
  const waiting=s&&(!r||Date.parse(s.at)>Date.parse(r.at));
  return `<div class="item" id="row-${id}"><div class="row"><div class="item-title"><span class="num">${num(id)||''}</span><a href="#/item/${id}">${esc(titleOf(id))}</a></div>${chips(id,p)}</div>
  ${s?`<div class="sub">${esc(s.note)}${s.link?`\n<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>`:''}</div><p class="meta">Submitted ${new Date(s.at).toLocaleString()}${waiting?' · <strong>needs review</strong>':''}</p>`:''}
  ${r?`<div class="review ${['pass','ready'].includes(r.status)?'ok':'warn'}"><strong>${esc(isCg?READY[r.status]:r.status==='pass'?'Passed':'Try again')}</strong>${r.note?`: ${esc(r.note)}`:''}${r.recheck?` · recheck ${esc(r.recheck)}`:''}<br><span class="meta">${esc(r.byName||r.by)} · ${new Date(r.at).toLocaleDateString()}</span></div>`:''}
  ${(s||isCg||!it.hasSubmission)&&(it.hasSubmission||isCg)?`<form class="rform" data-id="${id}"><div class="field"><textarea name="note" placeholder="${isCg?'Coaching focus, gaps, or why':'Feedback for the rep'}" style="min-height:70px"></textarea></div>
   ${isCg?`<div class="field" style="display:flex;gap:10px;flex-wrap:wrap"><select name="status" style="flex:1 1 220px"><option value="ready">Ready</option><option value="ready-coaching">Ready with focused coaching</option><option value="not-yet">Not yet</option></select><input name="recheck" type="date" style="flex:0 1 180px" aria-label="Recheck date"></div><div class="btns"><button class="btn small" type="submit">Record readiness call</button></div>`
   :`<div class="btns"><button class="btn small" name="status" value="pass" type="submit">Pass</button><button class="btn small" name="status" value="try-again" type="submit">Try again</button></div>`}</form>`:''}
  </div>`;};
 app.innerHTML=`<div class="crumb"><a href="#/team">Team</a> / ${esc(pp.name)}</div><div class="lesson-head"><h1>${esc(pp.name)}</h1><p class="meta" style="margin-top:8px">${esc(pp.email)}</p></div>
 ${m.standards.map(s=>{const x=stdProgress(s,progress);return `<section class="section"><h2>Standard ${s.n}: ${esc(s.title)}</h2><p class="meta">${x.done} of ${x.total} lessons complete</p><div class="items one">${[...s.lessons,s.cg].map(row).join('')}</div></section>`;}).join('')}`;
 app.querySelectorAll('.rform').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const status=e.submitter?.value&&e.submitter.name==='status'?e.submitter.value:f.elements.status.value;
  try{await api(`/api/academy/review/${encodeURIComponent(pp.email)}/${f.dataset.id}`,{body:{status,note:f.elements.note.value,recheck:f.elements.recheck?.value||''}});flash('Saved.');const y=scrollY;await person(mail);scrollTo(0,y);}catch(err){flash(err.message,true);}});
}

function openItems(){
 if(!me.manager)return notFound();
 const f=cat.meta?.facts||{},m=cat.meta;let total=0;
 const block=(label,ids)=>{const rows=ids.filter(id=>f[id]?.length);if(!rows.length)return '';return `<section class="section"><h2>${esc(label)}</h2><div class="items one">${rows.map(id=>{total+=f[id].length;return `<div class="item"><div class="item-title"><span class="num">${num(id)}</span><a href="#/item/${id}">${esc(titleOf(id))}</a></div><ul>${f[id].map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`;}).join('')}</div></section>`;};
 const html=block('Start here',m.start)+m.standards.map(s=>block(`Standard ${s.n}: ${s.title}`,[...s.lessons,...s.guides,s.cg])).join('');
 app.innerHTML=`<div class="lesson-head"><h1>Open items</h1><p class="lede" style="margin-top:10px">${total} facts to verify across the Academy. These are details that change: names, prices, targets, tools. Confirm each one and update the lesson source before the next content upload.</p></div>${html}`;
}

function upload(){
 if(!me.lead)return notFound();
 const m=cat.meta;
 app.innerHTML=`<div class="lesson-head"><h1>Academy content</h1><p class="lede" style="margin-top:10px">Lessons, quizzes and answer keys live only in Sungrown's private database. They're never stored in the website's code. Upload the content file here to publish or replace them.</p></div>
 <p>${m?`Current content built <strong>${esc(m.built)}</strong> · ${Object.keys(cat.items).length} items.`:'No content loaded yet.'}</p>
 <div class="field"><label class="label" for="file">Content file (academy-content.json)</label><input id="file" type="file" accept="application/json,.json"></div>
 <div class="btns"><button class="btn primary" id="go" disabled>Upload and replace</button></div><p id="up" class="meta"></p>`;
 const file=document.getElementById('file'),go=document.getElementById('go'),up=document.getElementById('up');let bundle=null;
 file.onchange=async()=>{try{bundle=JSON.parse(await file.files[0].text());if(bundle.format!=='sungrown-academy/1')throw Error('This is not an Academy content file.');go.disabled=false;up.textContent=`${Object.keys(bundle.items).length} items and ${Object.keys(bundle.quizzes).length} quizzes, built ${bundle.meta.built}.`;}catch(e){bundle=null;go.disabled=true;up.textContent=e.message;}};
 go.onclick=async()=>{if(!bundle)return;go.disabled=true;
  const entries=[...Object.entries(bundle.items).map(([k,v])=>({key:'item:'+k,data:v})),...Object.entries(bundle.quizzes).map(([k,v])=>({key:'quiz:'+k,data:v}))];
  const batches=[];let cur=[],size=0;for(const e of entries){const n=JSON.stringify(e).length;if(cur.length&&size+n>500000){batches.push(cur);cur=[];size=0;}cur.push(e);size+=n;}if(cur.length)batches.push(cur);
  try{await api('/api/academy/admin/content',{body:{replace:true,entries:[{key:'meta',data:bundle.meta}]}});
   for(let i=0;i<batches.length;i++){up.textContent=`Uploading ${i+1} of ${batches.length}…`;await api('/api/academy/admin/content',{body:{entries:batches[i]}});}
   up.textContent='Done.';flash('Academy content published.');await load();location.hash='#/';
  }catch(e){up.textContent=e.message;go.disabled=false;}};
}

function notFound(){app.innerHTML='<h1>Not found</h1><p><a href="#/">Back to the Academy</a></p>';}

async function signin(){
 nav.innerHTML='';
 let cfg={};try{cfg=await api('/api/academy/config');}catch{}
 app.innerHTML=`<div class="signin"><h1>Account Representative Academy</h1><p class="lede">Sign in with your Sungrown Google account. It's the same sign-in as the returns workspace, so one sign-in covers both.</p>
 ${cfg.google?`<a class="btn primary" href="/api/returns/auth/google?next=%2Facademy%2F">Sign in with Google</a>`:''}
 ${cfg.mode==='preview'?`<p class="meta" style="margin-top:24px">Preview: choose a fictional role. No real lessons are stored in the preview.</p><div class="btns"><button class="btn" data-demo="rep@demo.example">Sales rep</button><button class="btn" data-demo="lead@demo.example">Leadership</button></div>`:''}
 <p class="meta" style="margin-top:24px">Can't get in? Ask your manager to add your Sungrown email to the staff list.</p></div>`;
 app.querySelectorAll('[data-demo]').forEach(b=>b.onclick=async()=>{try{await api('/api/returns/demo-login',{body:{email:b.dataset.demo}});start();}catch(e){flash(e.message,true);}});
}

async function load(){cat=await api('/api/academy/catalog');me=cat.staff;}

async function route(){
 if(!me)return;
 renderNav();
 const h=decodeURIComponent((location.hash||'#/').slice(1));let m;
 try{
  if(h==='/'||h==='')home();
  else if(!cat.meta)home();
  else if((m=h.match(/^\/standard\/(\d)$/)))standard(m[1]);
  else if((m=h.match(/^\/item\/([a-z0-9-]+)$/)))await item(m[1]);
  else if(h==='/team')await team();
  else if((m=h.match(/^\/team\/(.+)$/)))await person(m[1]);
  else if(h==='/open-items')openItems();
  else if(h==='/upload')upload();
  else notFound();
 }catch(e){if(e.status===401){me=null;return signin();}app.innerHTML=`<h1>Something went wrong</h1><p>${esc(e.message)}</p>`;}
 if(!h.startsWith('/item/'))scrollTo(0,0);else scrollTo(0,0);
}

async function start(){
 try{await load();}catch(e){if(e.status===401||e.status===403)return signin();app.innerHTML=`<h1>The Academy is unavailable</h1><p>${esc(e.message)}</p>`;return;}
 if(location.hash==='#/upload'&&!me.lead)location.hash='#/';
 route();
}
addEventListener('hashchange',route);
// Upload is a lead-only page; leads land there when nothing is loaded yet.
start().then(()=>{if(me&&!cat.meta&&me.lead&&!location.hash)location.hash='#/upload';});
