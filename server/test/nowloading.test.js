const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const express=require('express');
const {validate,decide,publicRecords}=require('../src/nowloadingRules');
const {createStore}=require('../src/nowloadingStore');
const {createPublisher}=require('../src/nowloadingPublish');
const {createNowloading}=require('../src/nowloading');
const channelId='0123456789abcdef0123456789abcdef';
function body(extra={}) {return {kind:'record',streamerName:'검증',channelUrl:`https://chzzk.naver.com/${channelId}`,gameTime:{hours:2,minutes:0,seconds:27},clearDate:'2026-01-01',hasClearBadge:true,hasTrueEndingBadge:false,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/kmywllNsxH',...extra};}
function payload(extra={}) {const result=validate(body(extra));assert.equal(result.ok,true,JSON.stringify(result));return result.value;}
function report(extra={}) {return {channelId,followers:3000,nameMatch:true,times:[{seconds:7227,frame:'one'},{seconds:7227,frame:'two'}],clearBadgeFrames:[{frame:'a'},{frame:'b'}],...extra};}
function temporary(t) {const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-test-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;}

test('NowLoading validates its own time/date/league rules without changing the original game',()=>{
  assert.equal(payload().seconds,7227);
  assert.equal(validate(body({hasTrueEndingBadge:false})).ok,true);
  for(const extra of [{kind:'speedrun'},{hasClearBadge:false},{isCasual:true},{clearDate:'2026-02-30'},{clearDate:'2999-01-01'},{clipUrl:'https://chzzk.naver.com.evil.invalid/clips/abcde'},{gameTime:{hours:0,minutes:0,seconds:60}}])assert.equal(validate(body(extra)).ok,false);
  assert.equal(validate(body({kind:'shortcut',hasClearBadge:false,isShortcut:true})).ok,true);
  assert.equal(validate(body({kind:'shortcut',isShortcut:false})).ok,false);
  assert.equal(validate(body({kind:'shortcut',isShortcut:true,hasClearBadge:true})).ok,false);
  assert.equal(validate(body({kind:'shortcut',isShortcut:true,hasClearBadge:false,isRetry:true})).ok,false);
  const original=require('../src/validate');
  assert.equal(original.THRESHOLDS.record,10000);
  assert.equal(original.THRESHOLDS.speedrun,3000);
});
test('automatic approval requires independent matching frames, main badge, name, owner and current followers',()=>{
  const p=payload();assert.equal(decide(p,report()).approved,true);
  for(const extra of [{followers:2999},{followers:null},{channelId:'other'},{nameMatch:false},{times:[{seconds:7227,frame:'same'},{seconds:7227,frame:'same'}]},{times:[{seconds:7227,frame:'one'},{seconds:7228,frame:'two'}]},{clearBadgeFrames:[]},{error:'unavailable'}])assert.equal(decide(p,report(extra)).approved,false);
  assert.equal(decide(payload({hasTrueEndingBadge:true}),report()).approved,false);
  assert.equal(decide(payload({isRetry:true}),report()).approved,false);
  const cup=payload({kind:'shortcut',isShortcut:true,hasClearBadge:false});
  assert.equal(decide(cup,report({clearBadgeFrames:[],loadingBadgeFrames:[{frame:'a'},{frame:'b'}]})).approved,true);
  assert.equal(decide(cup,report({loadingBadgeFrames:[]})).approved,false);
  assert.equal(decide(p,report({clearBadgeFrames:[],loadingBadgeFrames:[{frame:'a'},{frame:'b'}]})).needsBadgeClip,true);
});
test('public output keeps the best per league and dates do not break ties',()=>{
  const p=payload();
  const rows=[{id:1,payload:{...p,seconds:10,clearDate:'2026-12-01'}},{id:2,payload:{...p,seconds:20,clearDate:'2020-01-01'}},{id:3,payload:{...p,channelId:'second',seconds:10,clearDate:'2010-01-01'}},{id:4,payload:{...p,kind:'shortcut',seconds:5}}];
  assert.deepEqual(publicRecords(rows).map(x=>x.id),[4,1,3]);
  assert.deepEqual(publicRecords(rows.filter(x=>x.id!==1)).map(x=>x.id),[4,3,2]);
});
test('Git publisher deploys approval, retries failed push, and deploys revocation',async t=>{
  const dir=temporary(t),repo=path.join(dir,'repo'),remote=path.join(dir,'remote.git');
  fs.mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'}).toString().trim();
  execFileSync('git',['init','--bare',remote],{stdio:'pipe'});git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('remote','add','origin',remote);
  fs.writeFileSync(path.join(repo,'data.js'),'globalThis.NOWLOADING_RECORDS=[];\n');git('add','.');git('commit','-m','initial');git('push','-u','origin','main');
  const store=createStore(path.join(dir,'db'));t.after(()=>store.close());
  const id=store.create(payload()).id;
  store.change(id,'approved',{automatic:true},'confirmed','auto_approve');
  const publisher=createPublisher(store,repo);
  git('remote','set-url','origin',path.join(dir,'missing.git'));
  await assert.rejects(publisher.flush());
  assert.equal(store.publication().published,0);
  git('remote','set-url','origin',remote);
  await publisher.flush();assert.equal(store.publication().published,2);
  assert.ok(fs.readFileSync(path.join(repo,'data.js'),'utf8').includes('"id": 1'));
  // A normal frontend commit must not block later automatic record publication.
  const editor=path.join(dir,'editor');
  execFileSync('git',['clone','-b','main',remote,editor],{stdio:'pipe'});
  const edit=(...args)=>execFileSync('git',args,{cwd:editor,stdio:'pipe'});
  edit('config','user.name','Editor');edit('config','user.email','editor@example.invalid');
  fs.writeFileSync(path.join(editor,'index.html'),'updated frontend');
  edit('add','index.html');edit('commit','-m','frontend update');edit('push','origin','main');
  store.change(id,'rejected',null,'incorrect','revoke');await publisher.flush();
  assert.equal(fs.readFileSync(path.join(repo,'index.html'),'utf8'),'updated frontend');
  assert.equal(store.publication().published,3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo,'records.json'),'utf8')),{version:1,recordSchema:4,revision:3,recordIds:[],badgeUpdateIds:[]});
  assert.ok(!fs.readFileSync(path.join(repo,'data.js'),'utf8').includes('"id": 1'));
  assert.ok(store.get(id).published_at);
});

test('isolated API queues OCR, approves only confirmed evidence, and requires admin origin for revocation',async t=>{
  const dir=temporary(t),store=createStore(dir);let accepted=true,pushes=0;
  const service=createNowloading({notifyStatus:()=>{},notifySubmission:()=>{},directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>accepted?{ok:true}:{ok:false,reason:'captcha'}},chzzk:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{pushes++;}},deploymentProbe:async()=>({version:1,revision:2,recordIds:[1]}),verifier:async()=>({...report(),approved:true,automatic:true})});
  const app=express();app.use(express.json());app.use('/api/nowloading',service.publicRouter);
  app.use('/api/admin/nowloading',(req,res,next)=>req.get('x-test-admin')==='yes'?next():res.sendStatus(401),service.adminRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(url,data,headers={})=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  accepted=false;assert.equal((await post('/api/nowloading/submissions',body())).status,403);accepted=true;
  const response=await post('/api/nowloading/submissions',body());assert.equal(response.status,202);const created=await response.json();
  for(let i=0;i<100&&store.get(created.id).status!=='approved';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(store.get(created.id).status,'approved');
  const status=await (await fetch(base+`/api/nowloading/submissions/${created.id}`)).json();
  assert.equal(status.entry.automatic,true);assert.equal(status.entry.token_hash,undefined);assert.equal(status.entry.payload,undefined);
  assert.equal(status.entry.liveStatus,'waiting');store.published(2);
  const deployed=await (await fetch(base+`/api/nowloading/submissions/${created.id}`)).json();
  assert.equal(deployed.entry.liveStatus,'listed');
  assert.equal((await fetch(base+'/api/nowloading/submissions/not-an-id')).status,404);
  assert.equal((await fetch(base+'/api/admin/nowloading/entries')).status,401);
  assert.equal((await post(`/api/admin/nowloading/entries/${created.id}/revoke`,{confirmed:true},{'x-test-admin':'yes','Origin':'http://other.test'})).status,403);
  assert.equal((await post(`/api/admin/nowloading/entries/${created.id}/revoke`,{confirmed:true},{'x-test-admin':'yes','Origin':'http://admin.test'})).status,200);
  assert.equal(store.get(created.id).status,'rejected');await service.flush();assert.ok(pushes>0);
});

test('VOD-only submissions enter manual review immediately without calling OCR',async t=>{
  const dir=temporary(t),store=createStore(dir);let calls=0;
  const service=createNowloading({notifyStatus:()=>{},notifySubmission:()=>{},directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>({ok:true})},chzzk:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},verifier:async()=>{calls++;throw new Error('OCR must not run');}});
  const app=express();app.use(express.json());app.use('/api/nowloading',service.publicRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const response=await fetch(base+'/api/nowloading/submissions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body({clipUrl:'',vodUrl:'https://chzzk.naver.com/video/12345'}))});
  assert.equal(response.status,202);const created=await response.json();
  assert.equal(created.status,'review');await service.work();assert.equal(calls,0);
  const row=store.get(created.id);assert.equal(row.report.manualOnly,true);assert.match(row.note,/OCR 없이/);
  const status=await (await fetch(base+`/api/nowloading/submissions/${created.id}`)).json();
  assert.equal(status.entry.evidenceType,'vod');assert.equal(status.entry.needsBadgeClip,false);
  const {verify}=require('../src/nowloadingVerifier');
  const report=await verify(row.payload,{getChannelById(){throw new Error('VOD should not resolve video or channel');}});
  assert.equal(report.manualOnly,true);assert.equal(report.approved,false);
});

test('only the submitter with fresh captcha can add a missing badge clip and requeue OCR',async t=>{
  const dir=temporary(t),store=createStore(dir);let validCaptcha=true,calls=0;
  const service=createNowloading({notifyStatus:()=>{},notifySubmission:()=>{},directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>({ok:validCaptcha,reason:'captcha'})},chzzk:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},verifier:async p=>{
    calls++;const r=report({clearBadgeFrames:p.badgeClipUrl?[{frame:'a'},{frame:'b'}]:[]});const result=decide(p,r);return {...r,...result,automatic:result.approved};
  }});
  const app=express();app.use(express.json());app.use('/api/nowloading',service.publicRouter);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(url,data)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const created=await (await post('/api/nowloading/submissions',body())).json();
  for(let i=0;i<100&&store.get(created.id).status!=='review';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(store.get(created.id).report.needsBadgeClip,true);assert.match(store.get(created.id).note,/관리자 승인까지 보류/);
  const path=`/api/nowloading/submissions/${created.id}/evidence`;
  const evidence={token:created.token,badgeClipUrl:'https://chzzk.naver.com/clips/xVesSKVEEg',captchaToken:'fresh'};
  assert.equal((await post(path,{...evidence,token:'another-browser'})).status,403);
  assert.equal((await post(path,{...evidence,badgeClipUrl:'https://attacker.invalid/video'})).status,400);
  validCaptcha=false;assert.equal((await post(path,evidence)).status,403);validCaptcha=true;
  assert.equal((await post(path,evidence)).status,202);
  for(let i=0;i<100&&store.get(created.id).status!=='approved';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(store.get(created.id).status,'approved');assert.equal(calls,2);
  assert.equal(store.get(created.id).payload.badgeClipUrl,evidence.badgeClipUrl);
  assert.equal((await post(path,evidence)).status,409);
  const status=await (await fetch(base+`/api/nowloading/submissions/${created.id}`)).json();
  assert.equal(status.entry.token_hash,undefined);assert.equal(status.entry.token,undefined);
});

test('deployment completion needs the published revision and distinguishes a superseded best record',async()=>{
  const {createDeploymentProbe,liveStatus}=require('../src/nowloadingDeployment');
  const row={id:7,revision:3,published_at:'2026-01-01'};
  assert.equal(liveStatus(row,null),'waiting');
  assert.equal(liveStatus(row,{revision:2,recordIds:[7]}),'waiting');
  assert.equal(liveStatus(row,{revision:3,recordIds:[7]}),'listed');
  assert.equal(liveStatus(row,{revision:4,recordIds:[8]}),'superseded');
  assert.equal(liveStatus({...row,published_at:null},{revision:3,recordIds:[7]}),'waiting');
  let calls=0,clock=0,fail=false;
  const probe=createDeploymentProbe({now:()=>clock,fetchImpl:async()=>{
    calls++;await new Promise(resolve=>setTimeout(resolve,5));
    if(fail)throw new Error('offline');
    return {ok:true,text:async()=>JSON.stringify({version:1,revision:3,recordIds:[7]})};
  }});
  const results=await Promise.all([probe(),probe(),probe()]);assert.equal(calls,1);assert.equal(results[0].revision,3);
  await probe();assert.equal(calls,1);
  clock=11000;fail=true;assert.equal((await probe()).revision,3);assert.equal(calls,2);
  clock=22000;fail=false;await probe();assert.equal(calls,3);
});

test('manifest migration keeps approved records, enriches public profiles and retries a failed first push',async t=>{
  const dir=temporary(t),repo=path.join(dir,'repo'),remote=path.join(dir,'remote.git');fs.mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'}).toString().trim();
  execFileSync('git',['init','--bare',remote],{stdio:'pipe'});git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('remote','add','origin',remote);
  fs.writeFileSync(path.join(repo,'data.js'),'globalThis.NOWLOADING_RECORDS=[];\n');git('add','.');git('commit','-m','legacy feed');git('push','-u','origin','main');
  const store=createStore(path.join(dir,'db'));t.after(()=>store.close());
  const id=store.create(payload()).id;store.change(id,'approved',{},'confirmed','approve');store.published(2);
  let lookups=0;
  const publisher=createPublisher(store,repo,{profileLookup:async()=>{lookups++;return {channelImageUrl:'https://nng-phinf.pstatic.net/public-profile.png'};}});
  git('remote','set-url','origin',path.join(dir,'missing.git'));await assert.rejects(publisher.flush());
  assert.equal(store.publication().published,2);
  git('remote','set-url','origin',remote);await publisher.flush();
  assert.equal(lookups,1);assert.equal(store.get(id).status,'approved');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo,'records.json'),'utf8')),{version:1,recordSchema:4,revision:2,recordIds:[id],badgeUpdateIds:[]});
  assert.ok(fs.readFileSync(path.join(repo,'data.js'),'utf8').includes('public-profile.png'));
  assert.equal(git('rev-list','--count','origin/main..HEAD'),'0');
});


test('only new accepted records notify Discord; notification errors never fail submission',async t=>{
  const dir=temporary(t),store=createStore(dir),notifications=[];let captchaOk=false;
  const service=createNowloading({notifyStatus:()=>{},directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>({ok:captchaOk,reason:'captcha'})},chzzk:{},publisher:{flush:async()=>{}},verifier:async()=>({approved:false}),notifySubmission:(entry,meta)=>{notifications.push({entry,meta});throw new Error('offline');}});
  const app=express();app.use(express.json());app.use(service.publicRouter);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();});
  const post=data=>fetch(`http://127.0.0.1:${server.address().port}/submissions`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await post(body())).status,403);assert.equal(notifications.length,0);captchaOk=true;
  assert.equal((await post(body({clipUrl:'',vodUrl:'https://chzzk.naver.com/video/12345'}))).status,202);
  assert.equal(notifications.length,1);assert.equal(notifications[0].meta.status,'review');assert.equal(notifications[0].entry.gameTime,payload().gameTime);
  assert.equal((await post(body())).status,409);assert.equal(notifications.length,1);
  assert.equal((await post(body({channelUrl:'https://chzzk.naver.com/'+ 'b'.repeat(32)}))).status,202);
  assert.equal(notifications.length,2);assert.equal(notifications[1].meta.status,'queued');
});
