import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs';import {handle as academy} from '../academy/core.mjs';import {adapter} from '../returns/dev.mjs';
// Fictional fixture content only. Real Academy lessons are uploaded to the private database, never committed.
const migrationNames=['0001_returns.sql','0002_delivery_receipts.sql','0003_launch_policy_proposal.sql','0004_confirm_monthly_cap_and_manual_exceptions.sql','0005_catalog_trust_credits.sql','0007_academy.sql'];
const migrations=await Promise.all(migrationNames.map(n=>readFile(new URL('../migrations/'+n,import.meta.url),'utf8')));
function setup(extra={}){const db=new DatabaseSync(':memory:');for(const m of migrations)db.exec(m);const env={RETURNS_MODE:'preview',ACADEMY_LOCAL:'true',RETURNS_DB:adapter(db),...extra};
 const call=(fn,base)=>async(path,body,auth)=>{const r=await fn(new Request(`https://preview.example/api/${base}/`+path,{method:body===undefined?'GET':'POST',headers:{origin:'https://preview.example',...(body!==undefined?{'content-type':'application/json'}:{}),...(auth?{cookie:auth.cookie,'x-csrf-token':auth.csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)}),env);return {status:r.status,body:await r.json(),headers:r.headers};};
 const t={db,env,returns:call(returns,'returns'),academy:call(academy,'academy')};
 t.login=async role=>{const r=await t.returns('demo-login',{email:role+'@demo.example'});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],csrf:r.body.staff.csrf};};
 return t;}
const fixture={meta:{built:'2026-01-01',start:[],standards:[{n:1,title:'Fixture standard',short:'',overview:'',lessons:['1-1'],guides:[],cg:'cg-1'}],facts:{'1-1':['A fictional fact']}},
 item:{id:'1-1',kind:'lesson',standard:1,title:'Fixture lesson',html:'<p>Fictional.</p><p><strong>Employee submission:</strong> x</p>',refs:'<p>source</p>'},
 quiz:[{q:'One?',options:['a','b'],answer:1,why:'Because.'},{q:'Two?',options:['a','b'],answer:0,why:'Because.'},{q:'Three?',options:['a','b'],answer:0,why:'.'},{q:'Four?',options:['a','b'],answer:0,why:'.'}]};
async function load(t,lead){const r=await t.academy('admin/content',{replace:true,entries:[{key:'meta',data:fixture.meta},{key:'item:1-1',data:fixture.item},{key:'quiz:1-1',data:fixture.quiz}]},lead);assert.equal(r.status,200,JSON.stringify(r.body));}

test('academy requires the shared staff sign-in',async()=>{const t=setup();assert.equal((await t.academy('catalog')).status,401);const rep=await t.login('rep');const r=await t.academy('catalog',undefined,rep);assert.equal(r.status,200);assert.equal(r.body.staff.manager,false);});

test('only leadership uploads content, and never into a public preview',async()=>{const t=setup();const rep=await t.login('rep'),lead=await t.login('lead');
 assert.equal((await t.academy('admin/content',{entries:[{key:'meta',data:{}}]},rep)).status,403);
 assert.equal((await t.academy('admin/content',{entries:[{key:'../x',data:{}}]},lead)).status,400);
 const pub=setup({ACADEMY_LOCAL:undefined});const lead2=await pub.login('lead');assert.equal((await pub.academy('admin/content',{entries:[{key:'meta',data:{}}]},lead2)).status,403);
 await load(t,lead);});

test('quiz answers are never sent before grading, and grading records the best score',async()=>{const t=setup();const lead=await t.login('lead'),rep=await t.login('rep');await load(t,lead);
 const it=await t.academy('item/1-1',undefined,rep);assert.equal(it.status,200);assert.ok(!JSON.stringify(it.body.quiz).includes('answer'));assert.ok(!JSON.stringify(it.body.quiz).includes('why'));assert.equal(it.body.facts.length,0);assert.equal(it.body.item.refs,'');
 const miss=await t.academy('quiz/1-1',{answers:[0,1,1,1]},rep);assert.equal(miss.body.score,0);assert.equal(miss.body.passed,false);
 const pass=await t.academy('quiz/1-1',{answers:[1,0,0,1]},rep);assert.equal(pass.body.score,3);assert.equal(pass.body.passed,true);
 const again=await t.academy('quiz/1-1',{answers:[0,1,1,1]},rep);assert.equal(again.body.quiz.best,3);assert.equal(again.body.quiz.passed,true);assert.equal(again.body.quiz.attempts,3);
 const mgr=await t.academy('item/1-1',undefined,lead);assert.deepEqual(mgr.body.facts,['A fictional fact']);});

test('reps submit work; managers review it and make readiness calls',async()=>{const t=setup();const lead=await t.login('lead'),rep=await t.login('rep');await load(t,lead);
 assert.equal((await t.academy('submit/1-1',{note:'',link:''},rep)).status,400);
 assert.equal((await t.academy('submit/1-1',{note:'ok',link:'javascript:alert(1)'},rep)).status,400);
 assert.equal((await t.academy('submit/1-1',{note:'Did the exercise',link:'https://docs.example/x'},rep)).status,200);
 assert.equal((await t.academy('team',undefined,rep)).status,403);
 assert.equal((await t.academy('review/rep%40demo.example/1-1',{status:'pass'},rep)).status,403);
 assert.equal((await t.academy('review/rep%40demo.example/1-1',{status:'ready'},lead)).status,400);
 assert.equal((await t.academy('review/rep%40demo.example/1-1',{status:'pass',note:'Good'},lead)).status,200);
 assert.equal((await t.academy('review/rep%40demo.example/cg-1',{status:'ready-coaching',recheck:'2026-02-01'},lead)).status,200);
 const team=await t.academy('team',undefined,lead);const me=team.body.team.find(x=>x.email==='rep@demo.example');assert.equal(me.progress['1-1'].review.status,'pass');assert.equal(me.progress['cg-1'].review.recheck,'2026-02-01');});

test('sign-in can return to the Academy, and only to known staff pages',async()=>{const t=setup({GOOGLE_CLIENT_ID:'id',GOOGLE_CLIENT_SECRET:'secret'});
 const go=async next=>{const r=await returns(new Request('https://preview.example/api/returns/auth/google?next='+encodeURIComponent(next)),t.env);assert.equal(r.status,302);return t.db.prepare('SELECT nonce FROM oauth_states ORDER BY rowid DESC').get().nonce;};
 assert.equal(JSON.parse(await go('/academy/')).next,'/academy/');
 assert.ok(!(await go('https://evil.example/')).startsWith('{'));});

test('the first-visit tour is remembered per person',async()=>{const t=setup();const lead=await t.login('lead'),rep=await t.login('rep');await load(t,lead);
 assert.equal((await t.academy('catalog',undefined,rep)).body.progress._tour,undefined);
 assert.equal((await t.academy('tour',{},rep)).status,200);
 assert.ok((await t.academy('catalog',undefined,rep)).body.progress._tour.seen);
 assert.equal((await t.academy('catalog',undefined,lead)).body.progress._tour,undefined);});
