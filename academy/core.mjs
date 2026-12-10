// Sungrown Account Representative Academy API (/api/academy/*).
// Sign-in is the shared staff session from the returns workspace (cookie sg_staff).
// Lesson content, quizzes and answer keys are NOT in this repository: leadership uploads
// them into the private D1 store, and they are only served to signed-in staff.
import {staffSession,staffDirectory,rolesOf} from '../returns/core.mjs';

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'}});
function fail(message,status=400){throw Object.assign(new Error(message),{status});}
const q=(env,sql,...args)=>env.RETURNS_DB.prepare(sql).bind(...args);
const now=()=>new Date().toISOString();
const clean=(s,n=2000)=>String(s??'').trim().slice(0,n);
const PASS_SCORE=0.75; // 3 of 4
const LESSON_REVIEW=['pass','try-again'];
const READINESS=['ready','ready-coaching','not-yet'];

export const SCHEMA=`CREATE TABLE IF NOT EXISTS academy_content(key TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS academy_progress(email TEXT NOT NULL,item TEXT NOT NULL,data TEXT NOT NULL,updated TEXT NOT NULL,PRIMARY KEY(email,item));`;
let ready=false;
async function ensure(env){if(ready)return;for(const sql of SCHEMA.split(';').map(s=>s.trim()).filter(Boolean))await q(env,sql).run();ready=true;}

const isManager=s=>rolesOf(s).some(r=>['manager','lead'].includes(r));
const isLead=s=>rolesOf(s).includes('lead');
const content=async(env,key)=>{const r=await q(env,'SELECT data FROM academy_content WHERE key=?',key).first();return r?JSON.parse(r.data):null;};
const progressOf=async(env,mail)=>{const {results}=await q(env,'SELECT item,data,updated FROM academy_progress WHERE email=?',mail).all();return Object.fromEntries(results.map(r=>[r.item,{...JSON.parse(r.data),updated:r.updated}]));};
async function saveProgress(env,mail,item,change){const r=await q(env,'SELECT data FROM academy_progress WHERE email=? AND item=?',mail,item).first();const data={...(r?JSON.parse(r.data):{}),...change};await q(env,'INSERT INTO academy_progress(email,item,data,updated) VALUES(?,?,?,?) ON CONFLICT(email,item) DO UPDATE SET data=excluded.data,updated=excluded.updated',mail,item,JSON.stringify(data),now()).run();return data;}
const people=async env=>Object.entries(await staffDirectory(env)).map(([email,m])=>({email,name:m.name||email,roles:rolesOf(m)}));
const learners=async env=>(await people(env)).filter(p=>p.roles.includes('rep'));

function publicMeta(meta,s){if(!meta)return null;const {facts,...rest}=meta;return isManager(s)?meta:rest;}

export async function handle(req,env){
 try{
  const url=new URL(req.url),path=url.pathname.replace(/^\/api\/academy\/?/,'').replace(/\/$/,'');
  if(!env.RETURNS_DB)fail('Academy storage is not configured.',503);
  if(!['GET','HEAD'].includes(req.method)){if(req.headers.get('origin')!==url.origin)fail('Request origin is not allowed.',403);if(Number(req.headers.get('content-length')||0)>800000)fail('Upload too large.',413);}
  const body=async()=>{const raw=await req.text();if(raw.length>800000)fail('Upload too large.',413);try{return JSON.parse(raw);}catch{fail('Invalid request.');}};
  await ensure(env);
  if(path==='config')return json({mode:env.RETURNS_MODE==='preview'?'preview':'live',google:!!env.GOOGLE_CLIENT_ID});
  const s=await staffSession(req,env);
  const me={email:s.email,name:s.name,roles:rolesOf(s),csrf:s.csrf,manager:isManager(s),lead:isLead(s)};

  if(path==='me')return json({staff:me});

  if(path==='catalog'&&req.method==='GET'){
   const meta=await content(env,'meta');
   const {results}=await q(env,"SELECT key,data FROM academy_content WHERE key LIKE 'item:%'").all();
   const items=Object.fromEntries(results.map(r=>{const d=JSON.parse(r.data);return [d.id,{id:d.id,title:d.title,kind:d.kind,standard:d.standard,hasSubmission:/^\d-\d+$/.test(d.id)&&/Employee submission/i.test(d.html)}];}));
   const {results:qz}=await q(env,"SELECT key FROM academy_content WHERE key LIKE 'quiz:%'").all();
   for(const r of qz){const id=r.key.slice(5);if(items[id])items[id].quiz=true;}
   return json({staff:me,meta:publicMeta(meta,s),items,progress:await progressOf(env,s.email)});
  }

  let m=path.match(/^item\/([a-z0-9-]+)$/);
  if(m&&req.method==='GET'){
   const item=await content(env,'item:'+m[1]);if(!item)fail('Lesson not found.',404);
   const quiz=await content(env,'quiz:'+m[1]);
   const progress=(await progressOf(env,s.email))[m[1]]||{};
   const meta=await content(env,'meta');
   return json({item:{...item,refs:isManager(s)?item.refs:''},facts:isManager(s)?(meta?.facts?.[m[1]]||[]):[],quiz:quiz?quiz.map(({q:question,options})=>({q:question,options})):null,progress});
  }

  m=path.match(/^quiz\/([a-z0-9-]+)$/);
  if(m&&req.method==='POST'){
   const quiz=await content(env,'quiz:'+m[1]);if(!quiz)fail('This lesson has no quiz.',404);
   const {answers}=await body();if(!Array.isArray(answers)||answers.length!==quiz.length)fail('Answer every question.');
   const results=quiz.map((x,i)=>({correct:Number(answers[i])===x.answer,answer:x.answer,why:x.why}));
   const score=results.filter(r=>r.correct).length,passed=score/quiz.length>=PASS_SCORE;
   const prev=(await progressOf(env,s.email))[m[1]]?.quiz||{};
   const qd={attempts:(prev.attempts||0)+1,best:Math.max(prev.best||0,score),total:quiz.length,last:score,passed:!!prev.passed||passed,passedAt:prev.passedAt||(passed?now():null)};
   await saveProgress(env,s.email,m[1],{quiz:qd});
   return json({score,total:quiz.length,passed,results,quiz:qd});
  }

  m=path.match(/^submit\/([a-z0-9-]+)$/);
  if(m&&req.method==='POST'){
   if(!await content(env,'item:'+m[1]))fail('Lesson not found.',404);
   const b=await body();const note=clean(b.note,4000),link=clean(b.link,500);
   if(!note&&!link)fail('Add a note or a link to your work.');
   if(link&&!/^https:\/\//.test(link))fail('Links must start with https://');
   const data=await saveProgress(env,s.email,m[1],{submission:{note,link,at:now()},review:null});
   return json({progress:data});
  }

  if(path==='tour'&&req.method==='POST'){await saveProgress(env,s.email,'_tour',{seen:now()});return json({ok:true});}

  if(path==='team'&&req.method==='GET'){
   if(!isManager(s))fail('Manager access required.',403);
   const list=[];
   for(const p of await learners(env))list.push({...p,progress:await progressOf(env,p.email)});
   return json({team:list});
  }

  m=path.match(/^team\/([^/]+)$/);
  if(m&&req.method==='GET'){
   if(!isManager(s))fail('Manager access required.',403);
   const mail=decodeURIComponent(m[1]).toLowerCase(),p=(await people(env)).find(x=>x.email===mail);if(!p)fail('Not on the staff list.',404);
   return json({person:p,progress:await progressOf(env,mail)});
  }

  m=path.match(/^review\/([^/]+)\/([a-z0-9-]+)$/);
  if(m&&req.method==='POST'){
   if(!isManager(s))fail('Manager access required.',403);
   const mail=decodeURIComponent(m[1]).toLowerCase(),item=m[2];
   if(!(await people(env)).some(x=>x.email===mail))fail('Not on the staff list.',404);
   if(mail===s.email&&!isLead(s))fail('Ask another manager to review your own work.',403);
   const b=await body(),status=clean(b.status,20);
   if(![...LESSON_REVIEW,...READINESS].includes(status))fail('Choose a decision.');
   if(item.startsWith('cg-')!==READINESS.includes(status))fail(item.startsWith('cg-')?'Choose a readiness decision.':'Choose Pass or Try Again.');
   const data=await saveProgress(env,mail,item,{review:{status,note:clean(b.note,2000),recheck:/^\d{4}-\d{2}-\d{2}$/.test(b.recheck||'')?b.recheck:null,by:s.email,byName:s.name,at:now()}});
   return json({progress:data});
  }

  if(path==='admin/content'&&req.method==='POST'){
   if(!isLead(s))fail('Leadership access required.',403);
   if(env.RETURNS_MODE==='preview'&&env.ACADEMY_LOCAL!=='true')fail('Real Academy content is never stored in the public preview. Upload it on www.sungrown.com.',403);
   const b=await body();if(!Array.isArray(b.entries)||!b.entries.length)fail('Nothing to upload.');
   const stmts=[];
   for(const e of b.entries){const key=clean(e.key,60);if(!(key==='meta'||/^(item|quiz):[a-z0-9-]{1,40}$/.test(key)))fail('Unexpected content key: '+key);stmts.push(q(env,'INSERT INTO academy_content(key,data,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,updated=excluded.updated',key,JSON.stringify(e.data),now()));}
   if(b.replace){stmts.unshift(q(env,'DELETE FROM academy_content'));}
   await env.RETURNS_DB.batch(stmts);
   const n=await q(env,'SELECT COUNT(*) AS n FROM academy_content').first();
   return json({ok:true,stored:n.n});
  }

  fail('Not found.',404);
 }catch(e){if(env.DEBUG_ERRORS==='true')console.error(e);return json({error:e.status?e.message:'Something went wrong. Please try again.'},e.status||500);}
}
