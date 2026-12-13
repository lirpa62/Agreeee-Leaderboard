const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),express=require('express');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createNowloading}=require('../src/nowloading');
const {validate}=require('../src/nowloadingRules');
function body(id=1,extra={}){return {kind:'record',streamerName:'알림 검증',channelUrl:'https://chzzk.naver.com/'+id.toString(16).padStart(32,'0'),gameTime:{hours:1,minutes:0,seconds:0},clearDate:'2026-01-01',hasClearBadge:true,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/fixtureClip',...extra};}
function payload(id=1){const checked=validate(body(id));assert.equal(checked.ok,true);return checked.value;}
async function setup(t,{enabled=true,verifier=async()=>({approved:false,automatic:false,reasons:['증빙 확인 필요']}),notifyStatus,chzzk={},finish=()=>{},getWork=()=>null}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-outcome-')),store=createStore(dir),events=[],intake=[];
  const service=createNowloading({directory:dir,repoDir:dir,store,enabled,verifier,chzzk,captcha:{verify:async()=>({ok:true})},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},notifySubmission:(sub,meta)=>intake.push({sub,meta}),notifyStatus:notifyStatus || ((sub,meta)=>events.push({sub,meta}))});
  const app=express();app.use(express.json());app.use('/public',service.publicRouter);app.use('/admin',service.adminRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{finish();await getWork();await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(route,data)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://admin.test'},body:JSON.stringify(data)});
  return {store,service,events,intake,post,base};
}
test('each completed OCR outcome notifies once, polling never repeats it, and explicit retry produces a new result',async t=>{
  let call=0;
  const {store,service,events,base}=await setup(t,{verifier:async()=>{
    call++;if(call===1)return {approved:true,automatic:true};if(call===2)return {approved:false,reasons:['시간 확인 필요']};throw new Error('worker failed');
  }});
  const a=store.create(payload(1)).id;await service.work();assert.equal(store.get(a).status,'approved');assert.equal(events.length,1);assert.equal(events[0].meta.status,'approved');
  await service.work();await fetch(base+`/public/submissions/${a}`);await fetch(base+'/admin/entries');assert.equal(events.length,1);
  const b=store.create(payload(2)).id;await service.work();assert.equal(store.get(b).status,'review');assert.equal(events.length,2);assert.match(events[1].meta.message,/시간 확인/);
  store.change(b,'queued',null,'재판독','retry');await service.work();assert.equal(store.get(b).status,'review');assert.equal(events.length,3);assert.match(events[2].meta.message,/자동 판독을 완료하지 못해/);
  await service.work();assert.equal(events.length,3);
});
test('VOD-only intake announces manual review once without a second result alert or OCR',async t=>{
  let calls=0;const {store,events,intake,post}=await setup(t,{verifier:async()=>{calls++;return {approved:false};}});
  const response=await post('/public/submissions',body(1,{clipUrl:'',vodUrl:'https://youtu.be/fixture'}));assert.equal(response.status,202);const created=await response.json();
  assert.equal(store.get(created.id).status,'review');assert.equal(intake.length,1);assert.equal(intake[0].meta.status,'review');assert.equal(events.length,0);assert.equal(calls,0);
  assert.equal((await post('/public/submissions',body(1,{clipUrl:'',vodUrl:'https://youtu.be/fixture'}))).status,409);assert.equal(intake.length,1);assert.equal(events.length,0);
});
test('queued-to-manual-review edits notify once, further edits and manual approval do not produce OCR result alerts',async t=>{
  const {store,events,post}=await setup(t,{enabled:false});const id=store.create(payload()).id;
  const edit=async color=>post(`/admin/entries/${id}/edit`,{confirmed:true,version:editVersion(store.get(id)),changes:{color}});
  assert.equal((await edit('#123456')).status,200);assert.equal(store.get(id).status,'review');assert.equal(events.length,1);assert.equal(events[0].meta.status,'review');
  assert.equal((await edit('#234567')).status,200);assert.equal(events.length,1);
  assert.equal((await post(`/admin/entries/${id}/approve`,{confirmed:true,version:editVersion(store.get(id))})).status,200);assert.equal(events.length,1);
});
test('a late OCR result does not alert after the administrator already approved the record',async t=>{
  let release,started,work;const ready=new Promise(resolve=>{started=resolve;}),pending=new Promise(resolve=>{release=resolve;});
  const {store,service,events,post}=await setup(t,{verifier:()=>{started();return pending;},finish:()=>release({approved:false}),getWork:()=>work});
  const id=store.create(payload()).id;work=service.work();await ready;
  assert.equal((await post(`/admin/entries/${id}/approve`,{confirmed:true,version:editVersion(store.get(id))})).status,200);
  release({approved:false,reasons:['late review result']});await work;assert.equal(store.get(id).status,'approved');assert.equal(events.length,0);
});
for(const failure of ['throw','reject'])test(`notification ${failure} does not change the committed approval`,async t=>{
  let calls=0;const {store,service}=await setup(t,{verifier:async()=>({approved:true,automatic:true}),notifyStatus:()=>{calls++;if(failure==='throw')throw new Error('offline');return Promise.reject(new Error('offline'));}});
  const id=store.create(payload()).id;await service.work();await new Promise(resolve=>setImmediate(resolve));assert.equal(store.get(id).status,'approved');assert.equal(calls,1);
});

test('committed manual-review notification gets ephemeral images while SQLite contains metadata only',async t=>{
 const {attachPreviews}=require('../src/nowloadingPreviews');const images=[{kind:'time',frame:'clip:main-0001.png',data:Buffer.from('private image')}];
 const {store,service,events}=await setup(t,{verifier:async()=>attachPreviews({approved:false,followers:3000,channelCheckedAt:'2026-12-13T10:00:00Z',reasons:['확인 필요']},images)});
 const id=store.create(payload()).id;await service.work();assert.equal(events.length,1);assert.equal(events[0].meta.images,images);assert.equal(events[0].meta.report.followers,3000);assert.equal(store.get(id).report.reviewImages,undefined);assert.doesNotMatch(JSON.stringify(store.get(id)),/private image/);
});

test('manual-only intake fetches follower context without blocking acceptance or running OCR',async t=>{
 let release,started;const ready=new Promise(resolve=>{started=resolve;}),lookup=new Promise(resolve=>{release=resolve;});
 const {store,intake,post}=await setup(t,{chzzk:{getChannelById:async()=>{started();return lookup;}},finish:()=>release(null)});
 const response=await post('/public/submissions',body(1,{clipUrl:'',vodUrl:'https://youtu.be/fixture'}));assert.equal(response.status,202);await ready;assert.equal(intake.length,0);
 const {id}=await response.json();assert.equal(store.get(id).status,'review');release({followerCount:4321});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(intake.length,1);assert.equal(intake[0].meta.report.followers,4321);assert.equal(intake[0].meta.report.manualOnly,true);assert.ok(Number.isFinite(Date.parse(intake[0].meta.report.channelCheckedAt)));
});
test('manual-only follower lookup failure still delivers a review notification',async t=>{
 const {intake,post}=await setup(t,{chzzk:{getChannelById:async()=>{throw Error('unavailable');}}});
 assert.equal((await post('/public/submissions',body(1,{clipUrl:'',vodUrl:'https://youtu.be/fixture'}))).status,202);
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(intake.length,1);assert.equal(intake[0].meta.report.manualOnly,true);
});
