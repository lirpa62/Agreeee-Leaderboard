const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const Database=require('better-sqlite3');
const express=require('express');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createNowloading}=require('../src/nowloading');
const {validate,publicRecords}=require('../src/nowloadingRules');
function payload(){
  const result=validate({kind:'record',streamerName:'즉시 승인 검증',channelUrl:'https://chzzk.naver.com/0123456789abcdef0123456789abcdef',gameTime:{hours:2,minutes:0,seconds:27},clearDate:'2026-01-01',hasClearBadge:true,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/fixtureClip'});
  assert.equal(result.ok,true);return result.value;
}
async function setup(t,{enabled=false,verifier=async()=>({approved:false}),finish=()=>{},getWork=()=>null}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-manual-approval-')),store=createStore(dir);
  const service=createNowloading({notifyStatus:()=>{},directory:dir,repoDir:dir,store,enabled,verifier,chzzk:{},captcha:{},notifySubmission:()=>{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{
    const revision=store.publication().revision;store.published(revision,store.approved().map(row=>({id:row.id,listedAt:new Date().toISOString()})));
  }}});
  const app=express();app.use(express.json());app.use('/admin',(req,res,next)=>req.get('x-test-admin')==='yes'?next():res.sendStatus(401),service.adminRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{finish();await getWork();await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}/admin`,headers={'Content-Type':'application/json','x-test-admin':'yes',Origin:'http://admin.test'};
  const post=(id,body,extra={})=>fetch(`${base}/entries/${id}/approve`,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  return {dir,store,service,post};
}
for(const outcome of ['rejected','automatically approved','execution failed']){
  test(`manual approval wins when a running OCR later ${outcome}`,async t=>{
    let release,reject,started,work;
    const begun=new Promise(resolve=>{started=resolve;}),pending=new Promise((resolve,fail)=>{release=resolve;reject=fail;});
    const {dir,store,service,post}=await setup(t,{enabled:true,verifier:()=>{started();return pending;},finish:()=>release({approved:false}),getWork:()=>work});
    const id=store.create(payload()).id;work=service.work();await begun;
    assert.equal(store.get(id).status,'processing');const version=editVersion(store.get(id));
    const body={confirmed:true,version,note:'관리자가 영상의 시간·배지·채널·팔로워를 확인했습니다.'};
    assert.equal((await post(id,body,{'x-test-admin':'no'})).status,401);
    assert.equal((await post(id,body,{Origin:'http://other.test'})).status,403);
    assert.equal((await post(id,{...body,confirmed:false})).status,400);
    assert.equal((await post(id,{...body,version:'stale'})).status,409);
    assert.equal(store.get(id).status,'processing');
    const response=await post(id,body);assert.equal(response.status,200);
    assert.equal((await response.json()).entry.automatic,false);
    const approved=store.get(id);assert.equal(approved.status,'approved');assert.equal(approved.note,body.note);assert.equal(approved.report.automatic,false);
    assert.deepEqual(publicRecords(store.approved()).map(row=>row.id),[id]);
    await service.flush();const before=store.get(id),publication=store.publication();assert.ok(before.published_at);assert.ok(before.first_published_at);
    if(outcome==='execution failed')reject(new Error('late OCR error'));
    else release({approved:outcome==='automatically approved',automatic:outcome==='automatically approved',reasons:['late result']});
    await work;
    const after=store.get(id);assert.equal(after.status,'approved');assert.equal(after.note,body.note);assert.deepEqual(after.report,before.report);
    assert.equal(after.published_at,before.published_at);assert.equal(after.first_published_at,before.first_published_at);assert.deepEqual(store.publication(),publication);
    const db=new Database(path.join(dir,'nowloading.db'),{readonly:true});assert.deepEqual(db.prepare('SELECT action FROM audit WHERE entry_id=?').all(id).map(row=>row.action),['approve']);db.close();
    assert.equal((await post(id,{confirmed:true,version:editVersion(after)})).status,409);
  });
}
test('queued records can be manually approved and rejected records cannot be approved',async t=>{
  let calls=0;const {store,service,post}=await setup(t,{verifier:async()=>{calls++;return {approved:false};}});
  const id=store.create(payload()).id;assert.equal(store.get(id).status,'queued');
  const response=await post(id,{confirmed:true,version:editVersion(store.get(id))});assert.equal(response.status,200);
  assert.equal(store.get(id).status,'approved');assert.equal(store.get(id).report.automatic,false);assert.match(store.get(id).note,/자동 판독 완료를 기다리지 않고/);await service.work();assert.equal(calls,0);
  const other=store.create(payload()).id;store.change(other,'rejected',null,'반려','reject');
  assert.equal((await post(other,{confirmed:true,version:editVersion(store.get(other))})).status,409);assert.equal(store.get(other).status,'rejected');
});
