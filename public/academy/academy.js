// Sungrown Account Representative Academy — signed-in staff portal ("mission control").
// All lesson content comes from /api/academy/* after sign-in; nothing is bundled here.
const app=document.getElementById('app'),nav=document.getElementById('nav'),notice=document.getElementById('notice');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SVGNS='http://www.w3.org/2000/svg';
let me=null,cat=null;

async function api(path,opts={}){
 const init={credentials:'same-origin',headers:{}};
 if(opts.body!==undefined){init.method='POST';init.headers['content-type']='application/json';init.headers['x-csrf-token']=me?.csrf||'';init.body=JSON.stringify(opts.body);}
 const r=await fetch(path,init);let data={};try{data=await r.json();}catch{}
 if(!r.ok)throw Object.assign(new Error(data.error||'Request failed.'),{status:r.status});
 return data;
}
function flash(msg,err=false){notice.textContent=msg;notice.classList.toggle('err',err);notice.classList.remove('hidden');clearTimeout(flash.t);flash.t=setTimeout(()=>notice.classList.add('hidden'),6000);}
const pref={get(k,d){try{return localStorage.getItem('sga.'+k)??d;}catch{return d;}},set(k,v){try{localStorage.setItem('sga.'+k,v);}catch{}}};

// ---------- sanitizers (content comes from the leadership upload) ----------
const OK_TAGS=new Set(['P','H2','H3','UL','OL','LI','STRONG','EM','B','I','A','BR','DIV','TABLE','THEAD','TBODY','TR','TH','TD','SPAN']);
function safe(html){
 const doc=new DOMParser().parseFromString(`<div>${html||''}</div>`,'text/html'),root=doc.body.firstChild;
 (function walk(el){for(const c of [...el.children]){if(!OK_TAGS.has(c.tagName)){c.replaceWith(...c.childNodes);walk(el);return;}
  for(const a of [...c.attributes]){const n=a.name.toLowerCase();if(n==='href'&&c.tagName==='A'){if(!/^(https:\/\/|#\/)/.test(a.value))c.removeAttribute('href');}else if(n!=='class'&&!(n==='data-ref'&&c.tagName==='DIV'))c.removeAttribute(a.name);}
  if(c.tagName==='A'&&/^https:/.test(c.getAttribute('href')||'')){c.setAttribute('target','_blank');c.setAttribute('rel','noopener');}
  walk(c);}})(root);
 return root.innerHTML;
}
const SVG_TAGS=new Set(['svg','g','path','line','polyline','polygon','circle','rect','ellipse','text','tspan','title']);
const SVG_ATTRS=new Set(['viewBox','d','x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','width','height','points','transform','class','text-anchor','dominant-baseline','role','aria-label']);
function safeSvg(src){
 const xml=String(src||'').replace(/^<svg(?![^>]*xmlns=)/,'<svg xmlns="http://www.w3.org/2000/svg"');const doc=new DOMParser().parseFromString(xml,'image/svg+xml'),root=doc.documentElement;
 if(root.nodeName!=='svg'||doc.querySelector('parsererror'))return null;
 (function walk(el){for(const c of [...el.children]){if(!SVG_TAGS.has(c.nodeName)){c.remove();continue;}for(const a of [...c.attributes])if(!SVG_ATTRS.has(a.name))c.removeAttribute(a.name);walk(c);}})(root);
 for(const a of [...root.attributes])if(!SVG_ATTRS.has(a.name))root.removeAttribute(a.name);
 return document.importNode(root,true);
}
const safeSrc=s=>/^(\/assets\/[\w.-]+|https:\/\/[\w.-]+\/[\w./?=&%-]*)$/.test(s||'')?s:'';

// ---------- progress model ----------
const P=id=>cat?.progress?.[id]||{};
function isDone(id,progress){const it=cat.items[id]||{},p=progress?.[id]||{};const quizOk=!it.quiz||!!p.quiz?.passed;return quizOk&&(!it.hasSubmission||p.review?.status==='pass');}
const cleared=(id,progress)=>!!(progress?.[id]||{}).quiz?.passed||isDone(id,progress);
const READY={'ready':'Ready','ready-coaching':'Ready with focused coaching','not-yet':'Not yet'};
function chips(id,progress){
 const it=cat.items[id]||{},p=progress||P(id),out=[];
 if(it.quiz)out.push(p.quiz?.passed?`<span class="chip ok">Quiz ${p.quiz.best}/${p.quiz.total}</span>`:p.quiz?`<span class="chip warn">Quiz ${p.quiz.best}/${p.quiz.total}</span>`:'<span class="chip">Quiz</span>');
 if(it.hasSubmission){const r=p.review?.status;out.push(r==='pass'?'<span class="chip ok">Passed</span>':r==='try-again'?'<span class="chip warn">Try again</span>':p.submission?'<span class="chip hot">In review</span>':'<span class="chip">Submission</span>');}
 if(it.kind==='cg'){const r=p.review?.status;out.push(r?`<span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:'<span class="chip">Readiness call</span>');}
 return out.length?`<div class="chips">${out.join('')}</div>`:'';
}
function stdProgress(std,progress){let done=0;for(const id of std.lessons)if(isDone(id,progress))done++;return {done,total:std.lessons.length};}
const num=id=>/^\d-\d+$/.test(id)?id:'';
const titleOf=id=>cat.items[id]?.title||id;
const SHORT={1:'Represent',2:'Sell',3:'The work',4:'Systems',5:'Products',6:'Grow'};
function nextWaypoint(){for(const s of cat.meta.standards)for(const id of s.lessons)if(!isDone(id,cat.progress))return id;return null;}
function missionDay(progress){const t=Object.values(progress||{}).map(p=>Date.parse(p.updated)).filter(Boolean);if(!t.length)return 1;return 1+Math.max(0,Math.floor((Date.now()-Math.min(...t))/864e5));}

// ---------- flight path ----------
// nodes: [{label, sub, href, state:'done'|'cleared'|''}], pos: 0..nodes.length-1, from: animate start
// Line-art private jet (side view), nose pointing +x, centred on the origin.
const JET=`<g class="jet"><path class="jet-trail" d="M-13 -4.6 H-34"/><path class="jet-body" d="M19 1.2 C17 -1.6 12 -3.2 4 -3.4 L-9 -3.4 L-15 -2.2 L-19 -0.6 L-18 1.4 L-12 2.8 L10 3 C15 3 18 2.4 19 1.2 Z"/><path class="jet-body" d="M-10 -3.3 L-15.5 -11.5 L-12 -11.5 L-5 -3.4"/><path class="jet-line" d="M-18.5 -11.5 H-9.5"/><rect class="jet-body" x="-12.5" y="-6.6" width="9" height="3.2" rx="1.6"/><path class="jet-body" d="M5 1.6 L-4 6.8 L-7.5 6.8 L-2 1.8"/><path class="jet-line" d="M13.6 -1.6 L16.6 -0.2 M9 -0.9 h1.4 M5.6 -0.9 h1.4 M2.2 -0.9 h1.4 M-1.2 -0.9 h1.4"/></g>`;
// Takeoff path: a flat runway, then a climbing turn. Waypoints are spaced evenly along the line, so the climb doesn't crowd.
function takeoffPts(n,x0,x1,base,rise){
 const th=Math.PI/3,R=rise/(1-Math.cos(th)),xr=x1-R*Math.sin(th);
 const N=360,run=xr-x0,arc=R*th,L=run+arc,curve=[];
 for(let k=0;k<=N;k++){const d=L*k/N;if(d<=run)curve.push([x0+d,base,0]);else{const a=(d-run)/R;curve.push([xr+R*Math.sin(a),base-R*(1-Math.cos(a)),a]);}}
 const at=d=>curve[Math.round(Math.max(0,Math.min(1,d/L))*N)];
 const nodes=[...Array(n)].map((_,i)=>at(L*i/(n-1)));
 const segs=nodes.slice(1).map((_,i)=>{const a=Math.round(N*i/(n-1)),b=Math.round(N*(i+1)/(n-1));return 'M'+curve.slice(a,b+1).map(p=>p[0].toFixed(1)+' '+p[1].toFixed(1)).join(' L');});
 return {pts:nodes,segs};
}
function flightSvg({nodes,pos,rise=110,h=190,id='fp',takeoff=false,big=false}){
 const W=1000,n=nodes.length,x0=46,x1=954,base=h-62;let pts,segs;
 if(takeoff){({pts,segs}=takeoffPts(n,x0,x1-30,base,rise));}
 else{pts=nodes.map((_,i)=>{const t=n>1?i/(n-1):0;return [x0+(x1-x0)*t,base-rise*Math.pow(t,1.35)+(i%2?6:-6)*Math.sin(t*Math.PI),0];});
  segs=pts.slice(1).map((p,i)=>{const [ax,ay]=pts[i],[bx,by]=p,dx=(bx-ax)/2;return `M${ax.toFixed(1)} ${ay.toFixed(1)} C${(ax+dx).toFixed(1)} ${ay.toFixed(1)} ${(bx-dx).toFixed(1)} ${by.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;});}
 const nextIdx=Math.min(n-1,Math.floor(pos)+1);
 let s=`<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="Flight path: ${Math.round(pos*10)/10} of ${n-1} legs flown" data-fp="${id}">`;
 if(takeoff){const xr=pts.find(p=>p[2]>0)?.[0]??x1;s+=`<path class="fp-runway" d="M${x0-20} ${base+13} H${(xr+40).toFixed(0)}"/>`;for(let x=x0+23;x<xr;x+=46)s+=`<path class="fp-runway-mark" d="M${x} ${base+13} h14"/>`;}
 s+=segs.map((d,i)=>`<path class="fp-route" d="${d}"/><path class="fp-done" d="${d}" data-seg="${i}" style="stroke-dasharray:0 9999"/>`).join('');
 nodes.forEach((nd,i)=>{const [x,y,ang]=pts[i],last=i===n-1;const cls=['fp-node',i<=pos&&i>0||i===0?'done':'',nd.state==='cleared'&&i>pos?'next':'',i===nextIdx&&i>pos?'next':'',last?'final':''].join(' ');
  const shape=last?`<rect class="${cls}" data-node="${i}" x="${x-7}" y="${y-7}" width="14" height="14" transform="rotate(45 ${x} ${y})"/>`:`<circle class="${cls}" data-node="${i}" cx="${x}" cy="${y}" r="${i===0?4:6}"/>`;
  const side=ang>0.35,lx=side?x+16:x,ly=side?y+16:y+(takeoff?33:26),anc=side?'start':'middle',short=String(nd.label).split(' ')[0];
  const lbl=`<text class="fp-label fp-long ${i<=Math.ceil(pos)?'on':''}" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anc}">${esc(nd.label)}</text><text class="fp-label fp-short ${i<=Math.ceil(pos)?'on':''}" x="${lx.toFixed(1)}" y="${(ly+12).toFixed(1)}" text-anchor="${anc}">${esc(short)}</text>${nd.sub?`<text class="fp-sub" x="${lx.toFixed(1)}" y="${(ly+14).toFixed(1)}" text-anchor="${anc}">${esc(nd.sub)}</text>`:''}`;
  s+=nd.href?`<a class="fp-hit" href="${nd.href}">${shape}${lbl}</a>`:shape+lbl;});
 s+=`<g data-ship>${big?'':'<circle class="fp-halo" r="12"/>'}<g transform="scale(${big?1.5:1})">${JET}</g></g></svg>`;
 return s;
}
function flyFlight(root,pos,from=0,{light=false,dur:fixed,accel=false}={}){
 const svg=root.querySelector('svg[data-fp]');if(!svg)return Promise.resolve();const nodesEl=[...svg.querySelectorAll('[data-node]')];
 const segs=[...svg.querySelectorAll('[data-seg]')],ship=svg.querySelector('[data-ship]'),lens=segs.map(p=>p.getTotalLength());
 const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const draw=v=>{segs.forEach((p,i)=>{const f=Math.max(0,Math.min(1,v-i));p.style.strokeDasharray=`${f*lens[i]} 9999`;});
  const i=Math.min(segs.length-1,Math.max(0,Math.floor(v))),f=Math.min(1,v-i),L=lens[i]||0;
  if(!segs.length){return;}const a=segs[i].getPointAtLength(f*L),b=segs[i].getPointAtLength(Math.min(L,f*L+1)),c=segs[i].getPointAtLength(Math.max(0,f*L-1));
  const ang=Math.atan2(b.y-c.y,b.x-c.x)*180/Math.PI;ship.setAttribute('transform',`translate(${a.x.toFixed(1)} ${a.y.toFixed(1)}) rotate(${ang.toFixed(1)})`);
  if(light)nodesEl.forEach(n=>n.classList.toggle('lit',Number(n.dataset.node)<=v+0.02));};
 if(reduce||from===pos){draw(pos);return Promise.resolve();}
 const t0=performance.now(),dur=fixed||900+600*Math.min(3,Math.abs(pos-from));
 const ease=accel?t=>t*t*(1.6-0.6*t):t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;
 return new Promise(done=>{(function step(now){const t=Math.min(1,(now-t0)/dur);draw(from+(pos-from)*ease(t));if(t<1)requestAnimationFrame(step);else done();})(t0);});
}
function missionNodes(progress){
 const m=cat.meta,nodes=[{label:'Runway',sub:'Day 1'}];let pos=0;
 for(const s of m.standards){const x=stdProgress(s,progress);pos+=x.total?x.done/x.total:0;nodes.push({label:`S${s.n} ${SHORT[s.n]||''}`,sub:`${x.done}/${x.total}`,href:`#/standard/${s.n}`});}
 nodes.push({label:'Wings',sub:'Capstone',href:'#/item/flight-school'});
 return {nodes,pos};
}
function legNodes(std,progress,override){
 const nodes=[{label:`S${std.n}`,sub:'Start'}];let pos=0,counting=true;
 for(const id of std.lessons){const c=override?.[id]??cleared(id,progress);if(c&&counting)pos++;else counting=false;nodes.push({label:id,sub:isDone(id,progress)?'Done':c?'Cleared':'',href:`#/item/${id}`,state:c?'cleared':''});}
 nodes.push({label:'Ready',sub:'Sign-off',href:`#/item/${std.cg}`});
 return {nodes,pos};
}

// ---------- media: schematics, photos with callouts, field footage, briefings ----------
function monitor({src,poster,label,duration}){
 const s=safeSrc(src),drive=s.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)/);
 if(drive)return `<div class="monitor"><iframe src="https://drive.google.com/file/d/${drive[1]}/preview" allow="autoplay; fullscreen" title="${esc(label)}"></iframe></div>`;
 if(s&&/\.(mp4|webm)$/.test(s))return `<div class="monitor"><video src="${esc(s)}" controls preload="metadata"${safeSrc(poster)?` poster="${esc(poster)}"`:''}></video></div>`;
 return `<div class="monitor">${safeSrc(poster)?`<img src="${esc(poster)}" alt="">`:''}<span class="rec">Awaiting transmission</span><span class="play" aria-hidden="true"></span><span class="tc">${esc(label||'')} · ${esc(duration||'0:30')}</span></div>`;
}
function briefing(b){
 if(!b)return '';
 return `<div class="briefing">${monitor({src:b.src,poster:b.poster,label:'Briefing',duration:b.duration})}<div><span class="mono hot">Incoming briefing</span><h3>${esc(b.speaker)}</h3><p class="mono" style="margin-bottom:8px">${esc(b.role)}</p><p>${esc(b.note||'')}</p></div></div>`;
}
function figure(m){
 const bar=`<div class="fig-bar"><span><b>Fig ${esc(m.fig||'')}</b> / ${esc(m.title||'')}</span><span>${esc({schematic:'Schematic',photo:'Field photo',video:'Field footage'}[m.kind]||'')}</span></div>`;
 const cap=m.caption?`<figcaption>${m.watchFor?'<span class="mono hot">Watch for</span>':''}${esc(m.caption)}</figcaption>`:'';
 const f=document.createElement('figure');f.className='fig';
 if(m.kind==='schematic'){f.innerHTML=bar+'<div class="fig-body"></div>'+cap;const svg=safeSvg(m.svg);if(svg)f.querySelector('.fig-body').append(svg);}
 else if(m.kind==='photo'){const src=safeSrc(m.src);f.innerHTML=bar+`<div class="fig-body"><div class="photo"><div class="photo-wrap"><img src="${esc(src)}" alt="${esc(m.alt||'')}">${(m.callouts||[]).map(c=>`<div class="co" style="left:${Number(c.x)||0}%;top:${Number(c.y)||0}%"><span>${esc(c.label)}${c.note?`<small>${esc(c.note)}</small>`:''}</span></div>`).join('')}</div><div></div></div></div>`+cap;}
 else if(m.kind==='video'){f.innerHTML=bar+`<div class="fig-body">${monitor({src:m.src,poster:m.poster,label:m.label||'Field',duration:m.duration})}</div>`+cap;}
 return f;
}
function mountMedia(root,media){root.querySelectorAll('div[data-ref]').forEach(el=>{const m=media?.[el.dataset.ref];if(m)el.replaceWith(figure(m));else el.remove();});}

// ---------- chrome ----------
function setReading(on){document.body.classList.toggle('reading',!!on);}
function renderNav(){
 const h=location.hash||'#/';
 const links=[['#/','Mission'],...(me.manager?[['#/team','Team'],['#/open-items','Open items']]:[]),...(me.lead?[['#/upload','Content']]:[])];
 nav.innerHTML=links.map(([href,t])=>`<a href="${href}"${(href==='#/'?h==='#/'||h==='':h.startsWith(href))?' aria-current="page"':''}>${t}</a>`).join('')+`<span class="who">${esc(me.name||me.email)}</span><button type="button" id="logout">Sign out</button>`;
 document.getElementById('logout').onclick=async()=>{try{await api('/api/returns/logout',{body:{}});}catch{}location.href='/academy/';};
}

// ---------- views ----------
function home(){
 setReading(false);
 const m=cat.meta;
 if(!m){app.innerHTML=`<section class="hero"><span class="mono">Standby</span><h1>Lessons aren't loaded yet</h1><p class="lede">${me.lead?'Upload the content file on the <a href="#/upload">Content</a> page.':'Check back soon.'}</p></section>`;return;}
 let done=0,total=0,quizzes=0,review=0;for(const s of m.standards){const x=stdProgress(s,cat.progress);done+=x.done;total+=x.total;}
 for(const [id,p] of Object.entries(cat.progress||{})){if(p.quiz?.passed)quizzes++;if(p.submission&&!p.review)review++;}
 const nxt=nextWaypoint(),first=(me.name||'').split(/[ ·]/)[0],{nodes,pos}=missionNodes(cat.progress);
 app.innerHTML=`
 <section class="hero"><span class="mono">Mission day <b>${missionDay(cat.progress)}</b> &nbsp;/&nbsp; Account Representative Academy</span>
  <h1>${first?`Welcome aboard, ${esc(first)}.`:'Welcome aboard.'}</h1>
  <p class="lede">Six standards from the runway to your wings, practiced on your live accounts. Clear each lesson's quiz, turn in the exercise, and your manager signs off.</p>
  <div class="flight" id="mission"><div class="fp-head"><span class="mono">Flight path</span><span class="mono">${done} of ${total} lessons complete</span></div>${flightSvg({nodes,pos,rise:150,h:240,id:'mission',takeoff:true})}</div>
  <div class="telemetry">
   <div><span class="mono">Lessons complete</span><div class="v">${done}<small> / ${total}</small></div></div>
   <div><span class="mono">Quizzes cleared</span><div class="v">${quizzes}<small> / ${total}</small></div></div>
   <div><span class="mono">In review</span><div class="v">${review}</div></div>
   <div><span class="mono hot">Next waypoint</span>${nxt?`<a class="v" href="#/item/${nxt}">${nxt} ${esc(titleOf(nxt))} →</a>`:'<div class="v">Wings</div>'}</div>
  </div>
 </section>
 ${m.briefings?.home?`<section class="section">${briefing(m.briefings.home)}</section>`:''}
 <section class="section"><div class="section-head"><h2>Pre-flight</h2><button type="button" class="tour-skip" id="replay">Replay the tour</button></div>
  <div class="rows">${m.start.map((id,i)=>`<a class="rowlink" href="#/item/${id}"><span class="n">0${i+1}</span><span><span class="t">${esc(titleOf(id))}</span><br><span class="s">${id==='flight-school'?'Days 1–60 and Earn Your Wings':'Orientation'}</span></span><span class="mono">Open →</span></a>`).join('')}</div></section>
 <section class="section"><div class="section-head"><h2>Six standards</h2><span class="mono">Each ends with a readiness call</span></div>
  <div class="grid3">${m.standards.map(s=>{const x=stdProgress(s,cat.progress),r=P(s.cg).review?.status;
   return `<a class="card" href="#/standard/${s.n}"><div class="row"><span class="mono">S${s.n} &nbsp;/&nbsp; <b>${x.done}/${x.total}</b></span>${r?`<span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:''}</div><h3>${esc(s.title)}</h3><p>${esc(s.short)}</p><div class="ticks">${s.lessons.map(id=>`<i class="${isDone(id,cat.progress)?'on':cleared(id,cat.progress)||P(id).submission?'wait':''}"></i>`).join('')}</div></a>`;}).join('')}</div></section>`;
 flyFlight(document.getElementById('mission'),pos,0);
 document.getElementById('replay').onclick=()=>showTour();
}

function standard(n){
 setReading(false);
 const s=cat.meta?.standards.find(x=>x.n===Number(n));if(!s)return notFound();
 const x=stdProgress(s,cat.progress),{nodes,pos}=legNodes(s,cat.progress);
 app.innerHTML=`
 <div class="crumb mono"><a href="#/">Mission</a> / Standard ${s.n}</div>
 <section class="hero"><span class="mono">Standard ${s.n} of 6 &nbsp;/&nbsp; <b>${x.done}/${x.total}</b> complete</span><h1>${esc(s.title)}</h1><p class="lede">${esc(s.overview)}</p>
 <div class="flight" id="leg"><div class="fp-head"><span class="mono">Leg ${s.n}</span><span class="mono">${pos} of ${s.lessons.length} waypoints cleared</span></div>${flightSvg({nodes,pos,rise:40,h:150,id:'leg'})}</div></section>
 ${cat.meta.briefings?.['s'+s.n]?`<section class="section">${briefing(cat.meta.briefings['s'+s.n])}</section>`:''}
 <section class="section"><div class="section-head"><h2>Waypoints</h2><span class="mono">${s.lessons.length} lessons</span></div>
  <div class="rows">${s.lessons.map(id=>`<a class="rowlink" href="#/item/${id}"><span class="n">${id}</span><span class="t">${esc(titleOf(id))}</span>${chips(id)}</a>`).join('')}</div></section>
 ${s.guides.length?`<section class="section"><div class="section-head"><h2>Reference</h2></div><div class="rows">${s.guides.map(id=>`<a class="rowlink" href="#/item/${id}"><span class="n">Guide</span><span class="t">${esc(titleOf(id))}</span><span class="mono">Open →</span></a>`).join('')}</div></section>`:''}
 <section class="section"><div class="section-head"><h2>Sign-off</h2></div><div class="rows"><a class="rowlink" href="#/item/${s.cg}"><span class="n">Ready</span><span><span class="t">${esc(titleOf(s.cg))}</span><br><span class="s">What passing looks like, and your manager's readiness call.</span></span>${chips(s.cg)}</a></div></section>`;
 flyFlight(document.getElementById('leg'),pos,0);
}

function seq(){const m=cat.meta,ids=[...m.start];for(const s of m.standards)ids.push(...s.lessons,...s.guides,s.cg);return ids;}

async function item(id){
 setReading(pref.get('reading','light')==='light');
 app.innerHTML='<p class="mono">Loading…</p>';
 const d=await api('/api/academy/item/'+encodeURIComponent(id));
 const it=d.item,std=cat.meta.standards.find(s=>s.n===it.standard);
 const order=seq(),i=order.indexOf(id),prev=order[i-1],next=order[i+1];
 const isLesson=!!std&&std.lessons.includes(id),hasSub=cat.items[id]?.hasSubmission;
 const light=document.body.classList.contains('reading');
 app.innerHTML=`
 <div class="crumb mono"><a href="#/">Mission</a>${std?` / <a href="#/standard/${std.n}">Standard ${std.n}: ${esc(std.title)}</a>`:''}</div>
 <div class="lesson-head"><div><span class="mono">${isLesson?`Lesson ${id} &nbsp;/&nbsp; Waypoint ${std.lessons.indexOf(id)+1} of ${std.lessons.length}`:it.kind==='cg'?'Sign-off':'Reference'}</span><h1>${esc(it.title)}</h1></div>
  <div class="mode-toggle" role="group" aria-label="Reading mode"><button type="button" data-mode="light" aria-pressed="${light}">Light</button><button type="button" data-mode="dark" aria-pressed="${!light}">Dark</button></div></div>
 <div class="layout">
  <article><div class="doc">${safe(it.html)}</div>
   ${d.quiz?`<section class="quiz" id="quiz"></section>`:''}
   <nav class="pager" aria-label="Lessons">${prev?`<a href="#/item/${prev}"><small>← Previous</small>${esc((num(prev)?prev+' ':'')+titleOf(prev))}</a>`:'<span></span>'}${next?`<a class="next" href="#/item/${next}"><small>Next →</small>${esc((num(next)?next+' ':'')+titleOf(next))}</a>`:''}</nav>
  </article>
  <aside class="side">
   ${isLesson?`<div class="panel"><span class="mono">Status</span><h2>Your progress</h2><div id="mystatus"></div></div>`:''}
   ${hasSub?`<div class="panel" id="submission"></div>`:''}
   ${me.manager&&(d.facts.length||it.refs)?`<div class="panel"><span class="mono">Managers only</span><h2>Behind this lesson</h2>
     ${d.facts.length?`<details class="mgr" open><summary>Facts to verify (${d.facts.length})</summary><ul>${d.facts.map(f=>`<li>${esc(f)}</li>`).join('')}</ul></details>`:''}
     ${it.refs?`<details class="mgr"><summary>Sources</summary><div class="doc" style="font-size:14px">${safe(it.refs)}</div></details>`:''}</div>`:''}
  </aside>
 </div>`;
 mountMedia(app.querySelector('.doc'),it.media);
 app.querySelectorAll('.mode-toggle button').forEach(b=>b.onclick=()=>{pref.set('reading',b.dataset.mode);setReading(b.dataset.mode==='light');app.querySelectorAll('.mode-toggle button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));});
 const progress=d.progress||{};
 const paintStatus=p=>{const el=document.getElementById('mystatus');if(el)el.innerHTML=chips(id,p)+(p.review?.note?`<div class="review ${p.review.status==='pass'?'ok':'warn'}"><strong>${esc(p.review.byName||'Manager')}:</strong> ${esc(p.review.note)}</div>`:'');};
 paintStatus(progress);
 if(d.quiz)quiz(id,std,d.quiz,progress,next,p=>{cat.progress[id]={...(cat.progress[id]||{}),...p};paintStatus(cat.progress[id]);});
 if(hasSub)submission(id,progress,p=>{cat.progress[id]=p;paintStatus(p);});
 app.focus({preventScroll:true});
}

function quiz(id,std,qs,progress,next,onSave){
 const el=document.getElementById('quiz'),prior=progress.quiz,need=Math.ceil(qs.length*.75);
 el.innerHTML=`<div class="quiz-head"><div><span class="mono">Waypoint check</span><h2>Clear ${esc(id)}</h2></div><span class="mono">${need} of ${qs.length} to clear${prior?` &nbsp;/&nbsp; best <b>${prior.best}/${prior.total}</b>`:''}</span></div>
 <form id="qform">${qs.map((q,i)=>`<div class="q"><fieldset><legend><span class="mono">Q${i+1}</span>${esc(q.q)}</legend>${q.options.map((o,j)=>`<label class="opt" data-q="${i}" data-o="${j}"><input type="radio" name="q${i}" value="${j}" required><span>${esc(o)}</span></label>`).join('')}<div class="why hidden" id="why${i}"></div></fieldset></div>`).join('')}
 <div class="btns"><button class="btn primary" type="submit">Check answers</button><span class="mono">Open book. Retakes allowed.</span></div></form><div id="qresult"></div>`;
 const form=document.getElementById('qform');
 form.onsubmit=async e=>{e.preventDefault();const answers=qs.map((_,i)=>Number(form.elements['q'+i].value));
  const btn=form.querySelector('button');btn.disabled=true;
  const before=std?legNodes(std,cat.progress).pos:0;
  try{const r=await api('/api/academy/quiz/'+id,{body:{answers}});
   r.results.forEach((x,i)=>{form.querySelectorAll(`.opt[data-q="${i}"]`).forEach(l=>{l.classList.remove('right','wrong');const o=Number(l.dataset.o);if(o===x.answer)l.classList.add('right');else if(o===answers[i])l.classList.add('wrong');});const w=document.getElementById('why'+i);w.classList.remove('hidden');w.innerHTML=`<strong>${x.correct?'Right.':'Not quite.'}</strong> ${esc(x.why)}`;});
   onSave({quiz:r.quiz});
   const res=document.getElementById('qresult');
   if(r.passed&&std){const {nodes,pos}=legNodes(std,cat.progress);
    res.innerHTML=`<div class="cleared"><div class="scan"></div><span class="mono hot">Waypoint ${esc(id)} &nbsp;/&nbsp; cleared</span><h3>${r.score===r.total?'Clean run.':'Waypoint cleared.'}</h3><span class="score">${r.score}/${r.total} correct &nbsp;/&nbsp; Leg ${std.n}: ${pos} of ${std.lessons.length} cleared</span>
     <div class="flight" id="cleared-leg">${flightSvg({nodes,pos,rise:40,h:150,id:'cleared'})}</div>
     <div class="btns">${next?`<a class="btn primary" href="#/item/${next}">Next waypoint →</a>`:''}<button class="btn small" type="button" id="retake" style="color:#E8EEF0;border-color:#34434B">Retake</button></div></div>`;
    flyFlight(document.getElementById('cleared-leg'),pos,Math.min(before,pos));
    res.scrollIntoView({behavior:'smooth',block:'nearest'});
   }else{
    res.innerHTML=`<div class="cleared miss"><span class="mono">Holding position</span><h3>${r.score}/${r.total}. ${need} needed to clear.</h3><span class="score">Review the notes under each question, then try again.</span><div class="btns"><button class="btn small" type="button" id="retake" style="color:#E8EEF0;border-color:#34434B">Retake</button></div></div>`;
   }
   document.getElementById('retake').onclick=()=>quiz(id,std,qs,{quiz:r.quiz},next,onSave);
  }catch(err){flash(err.message,true);btn.disabled=false;}
 };
}

function submission(id,progress,onSave){
 const el=document.getElementById('submission'),s=progress.submission,r=progress.review;
 el.innerHTML=`<span class="mono">Exercise</span><h2>Your submission</h2><p class="meta">Turn in the work described under Employee submission: a note, a link to the doc, deck or Pipedrive record, or both.</p>
 ${s?`<div class="sub">${esc(s.note)}${s.link?`\n<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>`:''}</div><p class="meta">Sent ${new Date(s.at).toLocaleDateString()}${r?'':' · waiting on your manager'}</p>`:''}
 ${r?`<div class="review ${r.status==='pass'?'ok':'warn'}"><strong>${r.status==='pass'?'Passed':'Try again'}</strong>${r.note?`: ${esc(r.note)}`:''}<br><span class="meta">${esc(r.byName||r.by)} · ${new Date(r.at).toLocaleDateString()}</span></div>`:''}
 <form id="sform"><div class="field"><label class="label" for="snote">${s?'Resubmit':'Notes'}</label><textarea id="snote" maxlength="4000" placeholder="What you did, what happened, what's next"></textarea></div>
 <div class="field"><label class="label" for="slink">Link (optional)</label><input id="slink" type="url" placeholder="https://"></div>
 <div class="btns"><button class="btn" type="submit">${s?'Resubmit':'Submit'}</button></div></form>`;
 document.getElementById('sform').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/academy/submit/'+id,{body:{note:document.getElementById('snote').value,link:document.getElementById('slink').value}});flash('Submitted. Your manager will review it.');onSave(d.progress);submission(id,d.progress,onSave);}catch(err){flash(err.message,true);}};
}

async function team(){
 setReading(false);
 if(!me.manager)return notFound();
 app.innerHTML='<p class="mono">Loading team…</p>';
 const {team}=await api('/api/academy/team');const m=cat.meta;
 app.innerHTML=`<section class="hero"><span class="mono">Flight operations</span><h1>Team progress</h1><p class="lede">Reps on the staff list. Open a rep to review submissions and make readiness calls.</p></section>
 ${team.length?`<div class="ac-table"><table class="grid-table"><thead><tr><th>Rep</th>${m.standards.map(s=>`<th title="${esc(s.title)}">S${s.n}</th>`).join('')}<th>Waiting on you</th><th>Last activity</th></tr></thead><tbody>
 ${team.map(t=>{const waiting=Object.entries(t.progress).filter(([,p])=>p.submission&&(!p.review||Date.parse(p.submission.at)>Date.parse(p.review.at))).length;const last=Object.values(t.progress).map(p=>p.updated).sort().at(-1);
  return `<tr><td><a href="#/team/${encodeURIComponent(t.email)}"><strong>${esc(t.name)}</strong></a><br><span class="meta">${esc(t.email)}</span></td>${m.standards.map(s=>{const x=stdProgress(s,t.progress),r=t.progress[s.cg]?.review?.status;return `<td class="n">${x.done}/${x.total}${r?`<br><span class="chip ${r==='ready'?'ok':'warn'}">${esc(READY[r])}</span>`:''}</td>`;}).join('')}<td class="n">${waiting?`<span class="chip hot">${waiting}</span>`:'—'}</td><td class="meta">${last?new Date(last).toLocaleDateString():'Not started'}</td></tr>`;}).join('')}
 </tbody></table></div>`:'<p class="lede">No one on the staff list has the rep role yet. Add reps to the staff list with role "rep".</p>'}`;
}

async function person(mail){
 setReading(false);
 if(!me.manager)return notFound();
 app.innerHTML='<p class="mono">Loading…</p>';
 const {person:pp,progress}=await api('/api/academy/team/'+encodeURIComponent(mail));const m=cat.meta;
 const row=id=>{const p=progress[id]||{},it=cat.items[id]||{},isCg=it.kind==='cg';const s=p.submission,r=p.review;
  const waiting=s&&(!r||Date.parse(s.at)>Date.parse(r.at));
  return `<div class="item" id="row-${id}"><div class="row"><div class="item-title"><span class="num">${num(id)||'Ready'}</span><a href="#/item/${id}">${esc(titleOf(id))}</a></div>${chips(id,p)}</div>
  ${s?`<div class="sub">${esc(s.note)}${s.link?`\n<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>`:''}</div><p class="meta">Submitted ${new Date(s.at).toLocaleString()}${waiting?' · <strong class="hot">needs review</strong>':''}</p>`:''}
  ${r?`<div class="review ${['pass','ready'].includes(r.status)?'ok':'warn'}"><strong>${esc(isCg?READY[r.status]:r.status==='pass'?'Passed':'Try again')}</strong>${r.note?`: ${esc(r.note)}`:''}${r.recheck?` · recheck ${esc(r.recheck)}`:''}<br><span class="meta">${esc(r.byName||r.by)} · ${new Date(r.at).toLocaleDateString()}</span></div>`:''}
  ${isCg||(it.hasSubmission&&s)?`<form class="rform" data-id="${id}"><div class="field"><textarea name="note" placeholder="${isCg?'Coaching focus, gaps, or why':'Feedback for the rep'}" style="min-height:70px"></textarea></div>
   ${isCg?`<div class="field" style="display:flex;gap:10px;flex-wrap:wrap"><select name="status" style="flex:1 1 220px"><option value="ready">Ready</option><option value="ready-coaching">Ready with focused coaching</option><option value="not-yet">Not yet</option></select><input name="recheck" type="date" style="flex:0 1 180px" aria-label="Recheck date"></div><div class="btns"><button class="btn small" type="submit">Record readiness call</button></div>`
   :`<div class="btns"><button class="btn small" name="status" value="pass" type="submit">Pass</button><button class="btn small" name="status" value="try-again" type="submit">Try again</button></div>`}</form>`:''}
  </div>`;};
 const {nodes,pos}=missionNodes(progress);
 app.innerHTML=`<div class="crumb mono"><a href="#/team">Team</a> / ${esc(pp.name)}</div><section class="hero"><span class="mono">${esc(pp.email)}</span><h1>${esc(pp.name)}</h1>
 <div class="flight" id="pflight">${flightSvg({nodes,pos,rise:150,h:240,id:'person',takeoff:true})}</div></section>
 ${m.standards.map(s=>{const x=stdProgress(s,progress);return `<section class="section"><div class="section-head"><h2>S${s.n} ${esc(s.title)}</h2><span class="mono">${x.done}/${x.total}</span></div>${[...s.lessons,s.cg].map(row).join('')}</section>`;}).join('')}`;
 flyFlight(document.getElementById('pflight'),pos,pos);
 app.querySelectorAll('.rform').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const status=e.submitter?.name==='status'&&e.submitter.value?e.submitter.value:f.elements.status.value;
  try{await api(`/api/academy/review/${encodeURIComponent(pp.email)}/${f.dataset.id}`,{body:{status,note:f.elements.note.value,recheck:f.elements.recheck?.value||''}});flash('Saved.');const y=scrollY;await person(mail);scrollTo(0,y);}catch(err){flash(err.message,true);}});
}

function openItems(){
 setReading(false);
 if(!me.manager)return notFound();
 const f=cat.meta?.facts||{},m=cat.meta;let total=0;
 const block=(label,ids)=>{const rows=ids.filter(id=>f[id]?.length);if(!rows.length)return '';return `<section class="section"><div class="section-head"><h2>${esc(label)}</h2></div>${rows.map(id=>{total+=f[id].length;return `<div class="item"><div class="item-title"><span class="num">${num(id)}</span><a href="#/item/${id}">${esc(titleOf(id))}</a></div><ul>${f[id].map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`;}).join('')}</section>`;};
 const html=block('Pre-flight',m.start)+m.standards.map(s=>block(`S${s.n} ${s.title}`,[...s.lessons,...s.guides,s.cg])).join('');
 app.innerHTML=`<section class="hero"><span class="mono">Pre-launch checklist</span><h1>Open items</h1><p class="lede">${total} facts to verify across the Academy: names, prices, targets and tools that change. Confirm each one and update the lesson source before the next content upload.</p></section>${html}`;
}

function upload(){
 setReading(false);
 if(!me.lead)return notFound();
 const m=cat.meta;
 app.innerHTML=`<section class="hero"><span class="mono">Ground control</span><h1>Academy content</h1><p class="lede">Lessons, quizzes and answer keys live only in Sungrown's private database. They're never stored in the website's code. Upload the content file here to publish or replace them.</p></section>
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
   up.textContent='Done.';flash('Academy content published.');await load();location.hash='#/';if(!cat.progress?._tour)showTour();
  }catch(e){up.textContent=e.message;go.disabled=false;}};
}


// ---------- first-visit takeoff tour ----------
const TOUR_STEPS=[
 {k:'Flight path',h:'This is your flight plan.',p:'Six standards take you from the runway to your wings. Each standard is one leg of the route, and the marker shows where you are. Your home screen always opens here.',art:()=>`<div class="flight">${flightSvg({nodes:[{label:'Runway'},{label:'S1'},{label:'S2'},{label:'S3'},{label:'S4'},{label:'Wings'}],pos:1.6,rise:90,h:170,id:'t1',takeoff:true})}</div>`},
 {k:'Waypoints',h:'Clear each waypoint.',p:'Every lesson is a waypoint. Read it, then take the four-question check at the bottom. Get three right to clear it. It\'s open book, and you can retake it as often as you like.',art:()=>`<div class="fig tour-fig"><div class="fig-body"><svg viewBox="0 0 520 120"><path class="s1" d="M30 60 H200"/><path class="hotS" d="M200 60 H330"/><path class="s2 dash" d="M330 60 H490"/><circle class="hotF" cx="70" cy="60" r="7"/><circle class="hotF" cx="200" cy="60" r="7"/><circle class="fillbg" cx="330" cy="60" r="10"/><circle class="hotS" cx="330" cy="60" r="10"/><circle class="hotF" cx="330" cy="60" r="4"/><circle class="fillbg" cx="460" cy="60" r="7"/><circle class="s2" cx="460" cy="60" r="7"/><text x="70" y="92" text-anchor="middle">2-1</text><text x="200" y="92" text-anchor="middle">2-2</text><text class="hotT" x="330" y="96" text-anchor="middle">2-3 CLEARED</text><text class="t2" x="460" y="92" text-anchor="middle">2-4</text><text class="t2" x="330" y="30" text-anchor="middle">Q1 Q2 Q3 Q4 · 3 TO CLEAR</text></svg></div></div>`},
 {k:'The work',h:'Then do it for real.',p:'Each lesson has an exercise on your live accounts. Turn in a note or a link, and your manager passes it or sends it back with feedback. At the end of each standard, your manager makes a readiness call.',art:()=>`<div class="fig tour-fig"><div class="fig-body"><svg viewBox="0 0 560 110">${[['READ',20],['CLEAR QUIZ',150],['TURN IN WORK',280],['MANAGER PASS',410]].map(([t,x],i)=>`<rect class="fillbg" x="${x}" y="34" width="${i?118:100}" height="40" rx="3"/><rect class="${i===3?'hotS':'s1'}" x="${x}" y="34" width="${i?118:100}" height="40" rx="3"/><text class="${i===3?'hotT':''}" x="${x+12}" y="58">${t}</text>`).join('')}<path class="s1" d="M120 54 H150 M268 54 H280 M398 54 H410"/><text class="t2" x="280" y="100" text-anchor="middle">LESSON COMPLETE WHEN ALL FOUR ARE DONE</text></svg></div></div>`},
 {k:'Reading',h:'Read your way.',p:'Lessons open in a light reading mode. Switch to dark at the top of any lesson. Along the way you\'ll find schematics, field photos, and short briefings from the leadership team.',art:()=>`<div class="fig tour-fig"><div class="fig-body"><svg viewBox="0 0 520 130"><rect x="60" y="14" width="160" height="104" rx="6" class="s1"/><rect x="300" y="14" width="160" height="104" rx="6" class="s2"/><path class="s2" d="M80 40 H180 M80 56 H200 M80 72 H170 M80 88 H190 M320 40 H420 M320 56 H440 M320 72 H410"/><rect class="hotS" x="320" y="82" width="120" height="26" rx="3"/><text x="140" y="128" text-anchor="middle" class="t2">DARK</text><text x="380" y="128" text-anchor="middle" class="t2">LIGHT</text><text class="hotT" x="380" y="99" text-anchor="middle">FIG 3-1</text></svg></div></div>`},
];
function closeTour(el,goto){api('/api/academy/tour',{body:{}}).catch(()=>{});cat.progress._tour={seen:new Date().toISOString()};el.remove();document.body.style.overflow='';removeEventListener('keydown',closeTour.key);if(goto)location.hash=goto;else route();}
async function showTour(){
 const el=document.createElement('div');el.className='tour';el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');el.setAttribute('aria-label','Academy tour');
 document.body.append(el);document.body.style.overflow='hidden';
 const first=(me.name||'').split(/[ ·]/)[0];
 const nodes=[{label:'Runway'},...cat.meta.standards.map(s=>({label:`S${s.n} ${SHORT[s.n]||''}`})),{label:'Wings'}];
 el.innerHTML=`<div class="tour-in"><div class="tour-top"><span class="mono">Pre-flight &nbsp;/&nbsp; Account Representative Academy</span><button type="button" class="tour-skip" data-skip>Skip tour</button></div>
  <div class="tour-stage"><div class="tour-count mono" aria-live="polite"></div>
  <div class="flight tour-flight" id="tour-fp">${flightSvg({nodes,pos:0,rise:230,h:320,id:'tour',takeoff:true,big:true})}</div>
  <div class="tour-title"><h1>${first?`Welcome aboard, ${esc(first)}.`:'Welcome aboard.'}</h1><p class="lede">Your next 60 days, from the runway to your wings.</p><div class="btns"><button class="btn primary" type="button" data-next>Show me how it works</button><button class="btn" type="button" data-skip>Skip</button></div></div></div></div>`;
 el.querySelectorAll('[data-skip]').forEach(b=>b.onclick=()=>closeTour(el));
 closeTour.key=e=>{if(e.key==='Escape')closeTour(el);};addEventListener('keydown',closeTour.key);
 el.querySelector('[data-next]').onclick=()=>tourStep(el,0);
 const stage=el.querySelector('.tour-stage'),count=el.querySelector('.tour-count'),fp=el.querySelector('#tour-fp');
 const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches,wait=ms=>new Promise(r=>setTimeout(r,ms));
 await flyFlight(fp,0,0);
 if(!reduce){for(const t of ['Runway 1','Throttle up']){count.textContent=t;count.classList.remove('tick');void count.offsetWidth;count.classList.add('tick');await wait(650);}count.textContent='Cleared for takeoff';}
 stage.classList.add('flying');
 await flyFlight(fp,nodes.length-1,0,{light:true,dur:reduce?1:3200,accel:true});
 if(!reduce){const ship=fp.querySelector('[data-ship]'),m=(ship.getAttribute('transform')||'').match(/translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/);
  if(m){const [x,y,a]=m.slice(1).map(Number),rad=a*Math.PI/180,t0=performance.now();fp.querySelector('[data-node="'+(nodes.length-1)+'"]')?.classList.add('boom');
   await new Promise(done=>{(function step(now){const t=Math.min(1,(now-t0)/900),d=520*t*t,s=1-t*.45;ship.setAttribute('transform',`translate(${(x+Math.cos(rad-0.25*t)*d).toFixed(1)} ${(y+Math.sin(rad-0.25*t)*d).toFixed(1)}) rotate(${(a-14*t).toFixed(1)}) scale(${s.toFixed(2)})`);ship.style.opacity=String(1-t*t);if(t<1)requestAnimationFrame(step);else done();})(t0);});}}
 count.textContent='';stage.classList.add('landed');el.querySelector('[data-next]').focus();
}
function tourStep(el,i){
 const st=TOUR_STEPS[i],last=i===TOUR_STEPS.length-1;
 el.querySelector('.tour-in').innerHTML=`<div class="tour-top"><span class="mono">Briefing ${i+1} of ${TOUR_STEPS.length} &nbsp;/&nbsp; ${esc(st.k)}</span><button type="button" class="tour-skip" data-skip>Skip tour</button></div>
 <div class="tour-step"><div class="tour-art">${st.art()}</div><div><h2>${esc(st.h)}</h2><p class="lede">${esc(st.p)}</p>
 <div class="tour-dots">${TOUR_STEPS.map((_,j)=>`<i class="${j<=i?'on':''}"></i>`).join('')}</div>
 <div class="btns">${i?'<button class="btn" type="button" data-back>Back</button>':''}<button class="btn primary" type="button" data-go>${last?'Start pre-flight →':'Next'}</button></div></div></div>`;
 el.querySelectorAll('[data-skip]').forEach(b=>b.onclick=()=>closeTour(el));
 el.querySelector('[data-back]')?.addEventListener('click',()=>tourStep(el,i-1));
 const go=el.querySelector('[data-go]');go.onclick=()=>last?closeTour(el,'#/item/0-1'):tourStep(el,i+1);go.focus();
 const f=el.querySelector('#t1');if(f)flyFlight(f.closest('.flight'),1.6,0);
}

function notFound(){setReading(false);app.innerHTML='<section class="hero"><span class="mono">Off course</span><h1>Not found</h1><p><a href="#/">Back to mission</a></p></section>';}

async function signin(){
 setReading(false);nav.innerHTML='';
 let cfg={};try{cfg=await api('/api/academy/config');}catch{}
 app.innerHTML=`<div class="signin"><span class="mono">Sungrown / Account Representative Academy</span><h1>Sign in to begin.</h1><p class="lede">Use your Sungrown Google account. It's the same sign-in as the returns workspace, so one sign-in covers both.</p>
 ${cfg.google?`<a class="btn primary" href="/api/returns/auth/google?next=%2Facademy%2F">Sign in with Google</a>`:''}
 ${cfg.mode==='preview'?`<p class="mono" style="margin-top:28px">Preview: choose a fictional role. No real lessons are stored in the preview.</p><div class="btns"><button class="btn" data-demo="rep@demo.example">Sales rep</button><button class="btn" data-demo="lead@demo.example">Leadership</button></div>`:''}
 <p class="meta" style="margin-top:28px">Can't get in? Ask your manager to add your Sungrown email to the staff list.</p></div>`;
 app.querySelectorAll('[data-demo]').forEach(b=>b.onclick=async()=>{try{await api('/api/returns/demo-login',{body:{email:b.dataset.demo}});start();}catch(e){flash(e.message,true);}});
}

async function load(){cat=await api('/api/academy/catalog');me=cat.staff;}

async function route(){
 if(!me)return;
 renderNav();
 const h=decodeURIComponent((location.hash||'#/').slice(1));let m;
 try{
  if(h==='/upload')upload();
  else if(h==='/'||h===''||!cat.meta)home();
  else if((m=h.match(/^\/standard\/(\d)$/)))standard(m[1]);
  else if((m=h.match(/^\/item\/([a-z0-9-]+)$/)))await item(m[1]);
  else if(h==='/team')await team();
  else if((m=h.match(/^\/team\/(.+)$/)))await person(m[1]);
  else if(h==='/open-items')openItems();
  else notFound();
 }catch(e){if(e.status===401){me=null;return signin();}app.innerHTML=`<section class="hero"><span class="mono">Signal lost</span><h1>Something went wrong</h1><p>${esc(e.message)}</p></section>`;}
 scrollTo(0,0);
}

async function start(){
 try{await load();}catch(e){if(e.status===401||e.status===403)return signin();app.innerHTML=`<section class="hero"><h1>The Academy is unavailable</h1><p>${esc(e.message)}</p></section>`;return;}
 if(location.hash==='#/upload'&&!me.lead)location.hash='#/';
 route();
 if(cat.meta&&!cat.progress?._tour)showTour();
}
addEventListener('hashchange',route);
start().then(()=>{if(me&&!cat.meta&&me.lead&&!location.hash)location.hash='#/upload';});
