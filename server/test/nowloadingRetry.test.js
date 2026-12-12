const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const express=require('express');
const {validate,decide,retryEligibility,publicRecords}=require('../src/nowloadingRules');const {createStore,editVersion}=require('../src/nowloadingStore');const {createNowloading}=require('../src/nowloading');const {verify}=require('../src/nowloadingVerifier');
const channelId='0123456789abcdef0123456789abcdef',other='f'.repeat(32);
function body(seconds=120,extra={}){return {kind:'record',streamerName:'재도전 검증',channelUrl:`https://chzzk.naver.com/${channelId}`,gameTime:{hours:Math.floor(seconds/3600),minutes:Math.floor(seconds%3600/60),seconds:seconds%60},clearDate:'2026-01-01',hasClearBadge:true,hasTrueEndingBadge:false,isCasual:false,isRetry:true,clipUrl:'https://chzzk.naver.com/clips/fixture12345',...extra};}
function payload(seconds=120,extra={}){const r=validate(body(seconds,extra));assert.equal(r.ok,true);return r.value;}
function cup(seconds=60,extra={}){return payload(seconds,{kind:'shortcut',isShortcut:true,isRetry:false,hasClearBadge:false,...extra});}
const base=(extra={})=>({id:1,status:'approved',payload:cup(),...extra});
const proof=p=>({channelId:p.channelId,followers:3000,nameMatch:true,times:[{frame:'clip:a',seconds:p.seconds},{frame:'clip:b',seconds:p.seconds}],clearBadgeFrames:[{frame:'clip:c'},{frame:'clip:d'}],loadingBadgeFrames:[]});
const seed=(store,p,status='approved')=>{const {id}=store.create(p);assert.ok(id);store.change(id,status,{automatic:false},'fixture',status==='approved'?'approve':'manual_review');return store.get(id);};
async function fixture(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-retry-')),store=createStore(dir);
 const service=createNowloading({directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>({ok:true})},chzzk:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},notifySubmission:()=>{},notifyStatus:()=>{},verifier:async(p,_chzzk,context)=>({...proof(p),...decide(p,proof(p),context),automatic:true}),...options});
 const app=express();app.use(express.json());app.use('/public',service.publicRouter);app.use('/admin',service.adminRouter);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));await new Promise(resolve=>setImmediate(resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(dir,{recursive:true,force:true});});
 const url=`http://127.0.0.1:${server.address().port}`;
 return {store,service,get:route=>fetch(url+route),post:(route,data)=>fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://admin.test'},body:JSON.stringify(data)})};
}
async function done(store,id){for(let i=0;i<100&&['queued','processing'].includes(store.get(id).status);i++)await new Promise(resolve=>setTimeout(resolve,5));return store.get(id);}

test('retry eligibility requires an approved cup but routes equal and shorter times to manual review',()=>{
 const p=payload();assert.equal(retryEligibility(p,base()).ok,true);
 for(const b of [undefined,base({status:'queued'}),base({status:'review'}),base({status:'rejected'}),base({payload:cup(60,{channelUrl:`https://chzzk.naver.com/${other}`})}),base({payload:payload(60)}),base({payload:{...cup(),seconds:0}})])assert.equal(retryEligibility(p,b).ok,false);
 for(const seconds of [59,60]){const r=retryEligibility(payload(seconds),base());assert.equal(r.ok,true);assert.equal(r.manualOnly,true);assert.match(r.reason,/수동 판정/);}
 assert.equal(retryEligibility(payload(),base()).manualOnly,undefined);
 assert.equal(retryEligibility(payload(61),base()).ok,true);
 assert.equal(retryEligibility({...p,kind:'ending'},undefined).ok,true);
});
test('retry can automatically approve only with trusted cup context and the existing OCR proofs',()=>{
 const p=payload(),r=proof(p);assert.equal(decide(p,r,{shortcutRecord:base()}).approved,true);
 assert.equal(decide(p,{...r,retryBase:base()}).approved,false);
 for(const bad of [{times:[]},{clearBadgeFrames:[]},{followers:2999},{channelId:other},{error:'failed'},{times:[{frame:'same',seconds:120},{frame:'same',seconds:120}]}])assert.equal(decide(p,{...r,...bad},{shortcutRecord:base()}).approved,false);
});
test('store chooses the fastest approved cup for the channel, supports exclusion, and ignores other states',async t=>{
 const {store}=await fixture(t);const slow=seed(store,cup(90)),fast=seed(store,cup(60));seed(store,cup(30),'rejected');seed(store,cup(20),'review');seed(store,cup(10,{channelUrl:`https://chzzk.naver.com/${other}`}));
 assert.equal(store.bestShortcut(channelId).id,fast.id);assert.equal(store.bestShortcut(channelId,fast.id).id,slow.id);
});
test('submission API accepts shorter and equal retries for immediate manual review and longer retries for OCR',async t=>{
 let calls=0;const f=await fixture(t,{verifier:async(p,_chzzk,context)=>{calls++;return {...proof(p),...decide(p,proof(p),context),automatic:true};}});
 assert.equal((await f.post('/public/submissions',body())).status,409);
 seed(f.store,cup(60,{channelUrl:`https://chzzk.naver.com/${other}`}));assert.equal((await f.post('/public/submissions',body())).status,409);
 const b=seed(f.store,cup());
 for(const seconds of [59,60]){
  const response=await f.post('/public/submissions',body(seconds));assert.equal(response.status,202);const data=await response.json();assert.equal(data.status,'review');assert.match(data.message,/수동 판정/);
  const row=f.store.get(data.id);assert.equal(row.status,'review');assert.equal(row.report.manualOnly,true);assert.equal(row.report.automatic,false);assert.equal(row.report.needsBadgeClip,false);assert.equal(row.report.retryBase.id,b.id);assert.equal(calls,0);
  f.store.change(data.id,'rejected',null,'fixture','reject');
 }
 const lookup=await f.get('/public/shortcut/'+channelId);assert.equal(lookup.headers.get('cache-control'),'no-store');const data=await lookup.json();assert.equal(data.best.id,b.id);assert.equal(data.best.seconds,60);assert.equal(data.best.token_hash,undefined);assert.equal((await f.get('/public/shortcut/invalid')).status,400);
 const response=await f.post('/public/submissions',body(61));assert.equal(response.status,202);const {id}=await response.json(),row=await done(f.store,id);
 assert.equal(row.status,'approved');assert.equal(row.report.automatic,true);assert.equal(row.report.retryBase.id,b.id);assert.equal(row.payload.isRetry,true);assert.equal(calls,1);
 assert.equal(publicRecords(f.store.approved()).find(r=>r.kind==='record').isRetry,true);
});
test('worker refuses a legacy queued retry without a cup before running OCR',async t=>{
 let calls=0;const f=await fixture(t,{verifier:async()=>{calls++;return {approved:true,automatic:true};}});
 const row=seed(f.store,payload(),'queued');await f.service.work();assert.equal(calls,0);assert.equal(f.store.get(row.id).status,'review');assert.match(f.store.get(row.id).note,/풍선컵/);
});
test('worker rechecks a cup revoked or made slower while OCR is running',async t=>{
 for(const action of ['revoke','edit'])await t.test(action,async t=>{
  let source;const f=await fixture(t,{verifier:async p=>{if(action==='revoke')f.store.change(source.id,'rejected',{},'fixture','revoke');else f.store.edit(source.id,cup(150),editVersion(f.store.get(source.id)),'fixture');return {...proof(p),approved:true,automatic:true};}});
  source=seed(f.store,cup());const row=seed(f.store,payload(),'queued');await f.service.work();const updated=f.store.get(row.id);
  assert.equal(updated.status,'review');assert.equal(updated.report.automatic,false);if(action==='revoke')assert.equal(updated.report.retryBase,undefined);else{assert.equal(updated.report.retryBase.id,source.id);assert.equal(updated.report.manualOnly,true);assert.match(updated.note,/수동 판정/);}assert.match(updated.note,/풍선컵/);
 });
});
test('admin edits and approvals enforce current cup eligibility and a cup cannot serve as its own base',async t=>{
 const f=await fixture(t),b=seed(f.store,cup()),row=seed(f.store,payload(120,{isRetry:false}),'review');
 const edit=(changes)=>f.post(`/admin/entries/${row.id}/edit`,{confirmed:true,version:editVersion(f.store.get(row.id)),changes});
 assert.equal((await edit({isRetry:true,gameTime:{hours:0,minutes:1,seconds:0}})).status,200);
 assert.equal((await edit({isRetry:true,gameTime:{hours:0,minutes:2,seconds:0}})).status,200);
 f.store.change(b.id,'rejected',{},'fixture','revoke');assert.equal((await f.post(`/admin/entries/${row.id}/approve`,{confirmed:true,version:editVersion(f.store.get(row.id))})).status,409);
 const self=seed(f.store,cup());assert.equal((await f.post(`/admin/entries/${self.id}/edit`,{confirmed:true,version:editVersion(self),changes:{kind:'record',isRetry:true,hasClearBadge:true,gameTime:{hours:0,minutes:2,seconds:0}}})).status,409);
});
test('real verifier passes trusted cup context into the decision and rejects forged context without inspecting video',async()=>{
 const p=payload(),chzzk={getChannelById:async()=>({channelName:p.streamerName,followerCount:3000})};let inspected=0;
 const options={shortcutRecord:base(),resolveClip:async()=>({channelId,url:'https://media.example.invalid/fixture.mp4'}),fetchVideo:async()=>{},inspect:async()=>{inspected++;return proof(p);}};
 const report=await verify(p,chzzk,options);assert.equal(report.approved,true);assert.equal(report.automatic,true);assert.equal(report.retryBase.id,1);assert.equal(inspected,1);
 const refused=await verify({...p,shortcutRecord:base()},chzzk,{...options,shortcutRecord:undefined});assert.equal(refused.approved,false);assert.equal(inspected,1);
});


test('matching OCR evidence never automatically approves an equal or shorter retry',()=>{
 for(const seconds of [59,60]){const p=payload(seconds),decision=decide(p,proof(p),{shortcutRecord:base()});assert.equal(decision.approved,false);assert.equal(decision.needsBadgeClip,false);assert.match(decision.reasons.join(' '),/수동 판정/);}
});
test('queued equal or shorter retries skip the verifier, including explicit reinspection',async t=>{
 for(const seconds of [59,60])await t.test(String(seconds),async t=>{
  let calls=0;const f=await fixture(t,{verifier:async()=>{calls++;throw Error('must not run');}});seed(f.store,cup());const row=seed(f.store,payload(seconds),'queued');await f.service.work();
  assert.equal(f.store.get(row.id).status,'review');assert.equal(f.store.get(row.id).report.manualOnly,true);assert.equal(calls,0);
  f.store.change(row.id,'queued',null,'fixture','retry');await f.service.work();assert.equal(f.store.get(row.id).status,'review');assert.equal(calls,0);
 });
});
test('administrators can manually approve equal or shorter retries after checking evidence',async t=>{
 const notices=[];const f=await fixture(t,{notifySubmission:(_p,meta)=>notices.push(meta)});seed(f.store,cup());
 const response=await f.post('/public/submissions',body(59));assert.equal(response.status,202);const {id}=await response.json();const row=f.store.get(id);assert.equal(row.status,'review');assert.equal(notices[0].status,'review');assert.match(notices[0].message,/수동 판정/);
 assert.equal((await f.post(`/admin/entries/${id}/approve`,{confirmed:true,version:editVersion(row)})).status,200);
 assert.equal(f.store.get(id).status,'approved');assert.equal(f.store.get(id).report.automatic,false);assert.equal(publicRecords(f.store.approved()).find(p=>p.kind==='record').seconds,59);
});
test('manual retries are accepted even when the OCR queue is full',async t=>{
 const f=await fixture(t);seed(f.store,cup());for(let i=0;i<20;i++)seed(f.store,payload(120,{isRetry:false,channelUrl:`https://chzzk.naver.com/${(i+1).toString(16).padStart(32,'0')}`}),'queued');
 assert.equal(f.store.list('queued').length,20);const response=await f.post('/public/submissions',body(60));assert.equal(response.status,202);const data=await response.json();assert.equal(data.status,'review');assert.equal(f.store.get(data.id).report.manualOnly,true);
});
test('verifier short-circuits equal and shorter retries before metadata or video work',async()=>{
 const unavailable=async()=>{assert.fail('manual review must not call external verification');};
 for(const seconds of [59,60]){
  const report=await verify(payload(seconds),{getChannelById:unavailable},{shortcutRecord:base(),resolveClip:unavailable,fetchVideo:unavailable,inspect:unavailable});
  assert.equal(report.approved,false);assert.equal(report.automatic,false);assert.equal(report.manualOnly,true);assert.equal(report.retryBase.id,1);assert.equal(report.needsBadgeClip,false);assert.match(report.reasons[0],/수동 판정/);
 }
});
