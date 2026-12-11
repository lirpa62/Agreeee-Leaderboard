const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const Database=require('better-sqlite3');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createNowloading}=require('../src/nowloading');
const {validate,publicRecords}=require('../src/nowloadingRules');
const {liveStatus}=require('../src/nowloadingDeployment');
const {createPublisher}=require('../src/nowloadingPublish');
const {execFileSync}=require('node:child_process');
const channelId='0123456789abcdef0123456789abcdef';
function payload(extra={}){
  const result=validate({kind:'record',streamerName:'수정 검증',channelUrl:`https://chzzk.naver.com/${channelId}`,gameTime:{hours:2,minutes:0,seconds:27},clearDate:'2026-01-01',hasClearBadge:true,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/kmywllNsxH',...extra});
  assert.equal(result.ok,true,JSON.stringify(result));return result.value;
}
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-admin-')),store=createStore(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});return {dir,store};
}
test('approved edits are audited, invalidate publication, and publish corrected fields without changing identity',async t=>{
  const {dir,store}=fixture(t),original=payload(),created=store.create(original);
  store.change(created.id,'approved',{automatic:true,clearBadgeFrames:[{frame:'old'}]},'판독 완료','auto_approve');
  store.published(store.publication().revision);
  const before=store.get(created.id),version=editVersion(before),revision=store.publication().revision;
  const next=payload({gameTime:{hours:1,minutes:12,seconds:34},clearDate:'2026-02-01',hasTrueEndingBadge:true,isRetry:true,color:'#e0ff71',vodUrl:'https://chzzk.naver.com/video/12345'});
  const result=store.edit(created.id,next,version,'증빙 확인 후 정정');
  assert.equal(result.row.status,'approved');assert.equal(result.row.published_at,null);
  assert.equal(result.row.revision,revision+1);assert.equal(store.publication().published,revision);
  assert.equal(result.row.report.automatic,false);assert.equal(result.row.report.adminEdited,true);
  assert.deepEqual(result.row.report.clearBadgeFrames,[{frame:'old'}]);
  assert.equal(store.owns(created.id,created.token),true);
  const published=publicRecords(store.approved())[0];
  assert.equal(published.seconds,4354);assert.equal(published.gameTime,'1:12:34');assert.equal(published.hasTrueEndingBadge,true);assert.equal(published.isRetry,true);assert.equal(published.vodUrl,next.vodUrl);assert.equal(published.automatic,false);
  assert.equal(published.channelId,channelId);assert.equal(published.id,created.id);
  assert.equal(liveStatus(result.row,{version:1,revision,recordIds:[created.id]}),'waiting');
  store.published(revision+1);
  assert.equal(liveStatus(store.get(created.id),{version:1,revision:revision+1,recordIds:[created.id]}),'listed');
  assert.equal(editVersion(store.get(created.id)),editVersion(result.row));
  const db=new Database(path.join(dir,'nowloading.db'),{readonly:true});
  const audit=JSON.parse(db.prepare("SELECT note FROM audit WHERE entry_id=? AND action='edit'").get(created.id).note);db.close();
  assert.deepEqual(audit.before,original);assert.deepEqual(audit.after,next);assert.equal(audit.note,'증빙 확인 후 정정');
  const noChange=store.edit(created.id,next,editVersion(store.get(created.id)),'same');
  assert.equal(noChange.unchanged,true);assert.equal(store.publication().revision,revision+1);
  assert.equal(store.edit(created.id,original,version,'stale').error,'conflict');
  assert.deepEqual(store.get(created.id).payload,next);
  // Exercise the real publisher using only a temporary local Git repository.
  const repo=path.join(dir,'repo');fs.mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.writeFileSync(path.join(repo,'data.js'),'globalThis.NOWLOADING_RECORDS=[];\n');git('add','.');git('commit','-m','initial');
  const publisher=createPublisher(store,repo,{push:false});
  await publisher.flush();
  const output=fs.readFileSync(path.join(repo,'data.js'),'utf8');
  assert.ok(output.includes('"gameTime": "1:12:34"'));assert.ok(output.includes('"hasTrueEndingBadge": true'));assert.ok(output.includes('"isRetry": true'));assert.ok(output.includes(next.vodUrl));
  assert.equal(JSON.parse(fs.readFileSync(path.join(repo,'records.json'),'utf8')).revision,revision+1);
  const latest=store.get(created.id);
  const linkEdit=store.edit(created.id,{...next,clipUrl:'https://chzzk.naver.com/clips/replacedClip'},editVersion(latest),'링크 교체');
  assert.equal(linkEdit.row.revision,revision+2);await publisher.flush();
  assert.ok(fs.readFileSync(path.join(repo,'data.js'),'utf8').includes('replacedClip'));
  assert.equal(store.publication().published,revision+2);
});
test('queued edits stop stale OCR approval and processing entries cannot be edited',t=>{
  const {store}=fixture(t),created=store.create(payload()),before=store.get(created.id);
  const changed=store.edit(created.id,payload({clipUrl:'https://chzzk.naver.com/clips/newClip'}),editVersion(before),'클립 교체');
  assert.equal(changed.row.status,'review');assert.equal(store.claim(),null);
  assert.equal(store.publication().revision,1);
  const second=store.create(payload({kind:'shortcut',isShortcut:true,hasClearBadge:false}));
  const processing=store.claim();assert.equal(processing.id,second.id);
  assert.equal(store.edit(second.id,processing.payload,editVersion(processing),'').error,'processing');
  assert.equal(store.get(second.id).status,'processing');
});
test('admin edit API enforces authentication, origin, version and league/evidence validation',async t=>{
  const {dir,store}=fixture(t);
  // Disabled workers and a stub publisher ensure this suite never reads clips or touches production.
  const service=createNowloading({notifyStatus:()=>{},directory:dir,repoDir:dir,store,enabled:false,chzzk:{},captcha:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}}});
  const created=store.create(payload());store.change(created.id,'review',{automatic:false},'검토 대기','manual_review');
  const app=express();app.use(express.json());app.use('/admin',(req,res,next)=>req.get('x-test-admin')==='yes'?next():res.sendStatus(401),service.adminRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();});
  const base=`http://127.0.0.1:${server.address().port}/admin`,headers={'Content-Type':'application/json','x-test-admin':'yes',Origin:'http://admin.test'};
  const post=(route,body,extra={})=>fetch(base+route,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  const endpoint=`/entries/${created.id}/edit`;
  const list=await (await fetch(base+'/entries',{headers})).json();const version=list.rows[0].version;
  assert.match(version,/^[a-f0-9]{64}$/);assert.equal(list.rows[0].token_hash,undefined);
  const body={confirmed:true,version,changes:{vodUrl:'https://youtu.be/abcdefghijk'}};
  assert.equal((await post(endpoint,body,{'x-test-admin':'no'})).status,401);
  assert.equal((await post(endpoint,body,{Origin:'http://other.test'})).status,403);
  assert.equal((await post(endpoint,{...body,confirmed:false})).status,400);
  assert.equal((await post(endpoint,{...body,version:undefined})).status,409);
  for(const changes of [
    {gameTime:{hours:0,minutes:0,seconds:0}},{gameTime:{hours:1,minutes:65,seconds:1}},
    {clearDate:'2026-02-30'},{clearDate:'2999-01-01'},{color:'invalid'},
    {hasClearBadge:false},{kind:'shortcut',hasClearBadge:true},
    {clipUrl:'javascript:alert(1)'},{clipUrl:'https://evil.invalid/clips/abcde'},
    {clipUrl:'',badgeClipUrl:'',vodUrl:''},
  ])assert.equal((await post(endpoint,{...body,changes})).status,400,JSON.stringify(changes));
  assert.deepEqual(store.get(created.id).payload,payload());
  // Unknown fields cannot move a submission to another channel or forge its OCR outcome.
  const response=await post(endpoint,{...body,changes:{...body.changes,channelId:'other',channelUrl:'https://chzzk.naver.com/other',streamerName:'other',seconds:1,status:'approved',automatic:true}});
  assert.equal(response.status,200);const updated=await response.json();
  assert.equal(updated.entry.payload.channelId,channelId);assert.equal(updated.entry.streamerName,'수정 검증');assert.equal(updated.entry.status,'review');assert.equal(updated.entry.payload.seconds,7227);assert.equal(updated.entry.automatic,false);
  assert.notEqual(updated.entry.version,version);assert.equal(updated.publication.revision,1);
  assert.equal((await post(endpoint,body)).status,409);
  assert.equal((await post(`/entries/${created.id}/approve`,{confirmed:true,version})).status,409);
  assert.equal((await post(`/entries/${created.id}/approve`,{confirmed:true,version:updated.entry.version})).status,200);
  assert.equal(store.get(created.id).status,'approved');
  const approved=store.get(created.id);
  const shortcut=await post(endpoint,{confirmed:true,version:editVersion(approved),changes:{kind:'shortcut',hasClearBadge:false,hasTrueEndingBadge:false,isRetry:false}});
  assert.equal(shortcut.status,200);assert.equal(store.get(created.id).payload.isShortcut,true);assert.equal(store.get(created.id).kind,'shortcut');
  assert.equal(store.get(created.id).payload.hasClearBadge,false);assert.equal(store.get(created.id).status,'approved');
});
