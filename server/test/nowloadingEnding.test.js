const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),express=require('express');
const {validate,decide,publicRecords}=require('../src/nowloadingRules');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createNowloading}=require('../src/nowloading');
const {liveStatus,createDeploymentProbe}=require('../src/nowloadingDeployment');
const channelId='a'.repeat(32),url=`https://chzzk.naver.com/${channelId}`;
const body=(extra={})=>({kind:'record',streamerName:'검증',channelUrl:url,gameTime:{hours:2,minutes:0,seconds:27},clearDate:'2026-01-01',color:'#123456',hasClearBadge:true,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/abcde12345',...extra});
const main=validate(body()).value;
const base={id:1,status:'approved',payload:main,first_published_at:'2026-01-02T00:00:00.000Z'};
const endingBody=(extra={})=>body({kind:'ending',baseEntryId:1,hasTrueEndingBadge:true,isCasual:true,gameTime:undefined,clearDate:'',color:'#ffffff',...extra});
const ending=()=>validate(endingBody(),{baseRecord:base}).value;
const proof=(extra={})=>({channelId,followers:3000,nameMatch:true,times:[],trueEndingBadgeFrames:[{frame:'clip:1',allThree:true},{frame:'clip:2',allThree:true}],...extra});
function temporary(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ending-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('badge-only validation inherits trusted classic record and accepts ending in either mode',()=>{
 const r=validate(endingBody(),{baseRecord:base});assert.equal(r.ok,true);assert.equal(r.value.kind,'ending');assert.equal(r.value.seconds,main.seconds);assert.equal(r.value.clearDate,main.clearDate);assert.equal(r.value.color,main.color);assert.equal(r.value.isCasual,null);assert.equal(r.value.endingIsCasual,undefined);
 for(const isCasual of [false,true]){const mode=validate(endingBody({isCasual}),{baseRecord:base});assert.equal(mode.ok,true);assert.equal(mode.value.seconds,main.seconds);assert.equal(mode.value.isCasual,null);}
 for(const source of [undefined,{...base,status:'rejected'},{...base,payload:{...main,kind:'shortcut'}},{...base,payload:{...main,channelId:'b'.repeat(32)}}])assert.equal(validate(endingBody(),{baseRecord:source}).ok,false);
 assert.equal(validate(endingBody({baseEntryId:2}),{baseRecord:base}).ok,false);assert.equal(validate(endingBody({hasTrueEndingBadge:false}),{baseRecord:base}).ok,false);
 assert.equal(validate(body({isCasual:true,hasTrueEndingBadge:true})).ok,false);
 assert.equal(validate(endingBody({clipUrl:'',vodUrl:''}),{baseRecord:base}).ok,false);
});
test('ending approval requires two independent same-frame triples plus owner, followers and name, without time OCR',()=>{
 const p={...ending(),isRetry:true};assert.equal(decide(p,proof()).approved,true);
 for(const extra of [{followers:2999},{nameMatch:false},{channelId:'other'},{error:'failed'},{trueEndingBadgeFrames:[]},{trueEndingBadgeFrames:[{frame:'same',allThree:true},{frame:'same',allThree:true}]},{trueEndingBadgeFrames:[{frame:'one',allThree:true},{frame:'two',allThree:false}]}])assert.equal(decide(p,proof(extra)).approved,false);
 assert.equal(decide(p,proof({manualOnly:true})).approved,false);
 const full={...main,hasTrueEndingBadge:true};assert.equal(decide(full,proof()).approved,false);
 assert.equal(decide(full,proof({times:[{frame:'1',seconds:main.seconds},{frame:'2',seconds:main.seconds}],clearBadgeFrames:[{frame:'1'},{frame:'2'}]})).approved,true);
});
test('ending is folded into current main best without new row or time/date/listing changes and can be revoked',()=>{
 const event={id:2,payload:ending()};let rows=publicRecords([base,event]);assert.equal(rows.length,1);assert.equal(rows[0].id,1);assert.equal(rows[0].hasTrueEndingBadge,true);assert.equal(rows[0].seconds,main.seconds);assert.equal(rows[0].clearDate,main.clearDate);assert.equal(rows[0].listedAt,base.first_published_at);assert.equal(rows[0].endingClipUrl,event.payload.clipUrl);assert.equal(rows[0].firstEnding,false);
 const faster={...base,id:3,payload:{...main,seconds:100,hasTrueEndingBadge:false}};rows=publicRecords([base,event,faster],{ending:{channelId}});assert.equal(rows[0].id,3);assert.equal(rows[0].hasTrueEndingBadge,true);assert.equal(rows[0].firstEnding,true);
 assert.equal(publicRecords([base,faster])[0].hasTrueEndingBadge,false);
 assert.equal(publicRecords([{...base,payload:{...main,hasTrueEndingBadge:true}},faster])[0].hasTrueEndingBadge,true);
 assert.deepEqual(publicRecords([event]),[]);
});
test('ending deployment status requires explicit badge update acknowledgement and validates manifests',async()=>{
 const row={id:2,kind:'ending',revision:5,published_at:'2026-01-01'};
 assert.equal(liveStatus(row,{revision:4,recordIds:[1],badgeUpdateIds:[2]}),'waiting');assert.equal(liveStatus(row,{revision:5,recordIds:[1],badgeUpdateIds:[2]}),'listed');assert.equal(liveStatus(row,{revision:5,recordIds:[1]}),'unlinked');
 const probe=createDeploymentProbe({fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({version:1,revision:5,recordIds:[1],badgeUpdateIds:['bad']})})});assert.equal(await probe(),null);
});
test('isolated ending API looks up main, auto approves badge-only, keeps rank data and blocks duplicates/revoked bases',async t=>{
 const dir=temporary(t),store=createStore(dir);const id=store.create(main).id;store.change(id,'approved',{},'','approve');let calls=0;
 const service=createNowloading({store,directory:dir,repoDir:dir,enabled:true,captcha:{verify:async()=>({ok:true})},chzzk:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},notifySubmission:()=>{},notifyStatus:()=>{},verifier:async p=>{calls++;return {...proof(),...decide(p,proof()),automatic:true};}});
 const app=express();app.use(express.json());app.use('/api/nowloading',service.publicRouter);app.use('/api/admin/nowloading',service.adminRouter);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));service.close();});const address=`http://127.0.0.1:${server.address().port}`;
 const get=async route=>(await fetch(address+route)).json();const post=(route,value)=>fetch(address+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://admin.test'},body:JSON.stringify(value)});
 assert.equal((await get('/api/nowloading/completion/'+channelId)).base.id,1);assert.equal((await get('/api/nowloading/completion/'+'b'.repeat(32))).base,null);
 assert.equal((await post('/api/nowloading/submissions',endingBody({baseEntryId:99}))).status,400);
 const result=await post('/api/nowloading/submissions',endingBody());assert.equal(result.status,202);const created=await result.json();for(let i=0;i<100&&store.get(created.id).status!=='approved';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(store.get(created.id).status,'approved');assert.equal(calls,1);assert.equal(store.get(created.id).payload.seconds,main.seconds);assert.equal(store.firsts().ending,undefined);assert.equal(store.setFirst('main',created.id,{expected:null}).error,'ineligible');assert.equal(store.bestHall(channelId).id,1);assert.equal((await get('/api/nowloading/completion/'+channelId)).base.hasTrueEndingBadge,true);
 assert.equal((await post('/api/nowloading/submissions',endingBody())).status,409);
 const before=store.get(created.id);const edited=await post(`/api/admin/nowloading/entries/${created.id}/edit`,{confirmed:true,version:editVersion(before),changes:{kind:'shortcut',gameTime:{hours:0,minutes:1,seconds:0},clearDate:'2020-01-01',color:'#ffffff',clipUrl:'https://chzzk.naver.com/clips/newclip123'}});assert.equal(edited.status,200);assert.equal(store.get(created.id).payload.kind,'ending');assert.equal(store.get(created.id).payload.seconds,main.seconds);assert.equal(store.get(created.id).payload.clearDate,main.clearDate);
 store.change(created.id,'rejected',{},'','revoke');assert.equal(store.hasTrueEnding(channelId),false);store.change(1,'rejected',{},'','revoke');assert.equal((await get('/api/nowloading/completion/'+channelId)).base,null);
 assert.equal((await post(`/api/admin/nowloading/entries/${created.id}/approve`,{confirmed:true})).status,409);
});
test('VOD-only ending bypasses OCR and awaits manual confirmation',async t=>{
 const dir=temporary(t),store=createStore(dir);store.change(store.create(main).id,'approved',{},'','approve');let calls=0;
 const service=createNowloading({store,directory:dir,repoDir:dir,enabled:true,captcha:{verify:async()=>({ok:true})},chzzk:{},publisher:{flush:async()=>{}},notifySubmission:()=>{},notifyStatus:()=>{},verifier:async()=>{calls++;throw Error('unexpected OCR');}});
 const app=express();app.use(express.json());app.use(service.publicRouter);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));service.close();});
 const response=await fetch(`http://127.0.0.1:${server.address().port}/submissions`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(endingBody({clipUrl:'',vodUrl:'https://chzzk.naver.com/video/12345'}))});assert.equal(response.status,202);const result=await response.json();assert.equal(result.status,'review');await service.work();assert.equal(calls,0);
});
test('publisher acknowledges badge-only application and preserves main NEW timestamp through revoke',async t=>{
 const {execFileSync}=require('node:child_process'),vm=require('node:vm'),{createPublisher}=require('../src/nowloadingPublish');
 const dir=temporary(t),repo=path.join(dir,'repo');fs.mkdirSync(repo);const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
 git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');fs.writeFileSync(path.join(repo,'data.js'),'globalThis.NOWLOADING_RECORDS=[];');git('add','.');git('commit','-m','initial');
 const store=createStore(path.join(dir,'db'));t.after(()=>store.close());store.change(store.create(main).id,'approved',{},'','approve');const publisher=createPublisher(store,repo,{push:false,now:()=>base.first_published_at});await publisher.flush();
 const first=store.get(1).first_published_at;const id=store.create(ending()).id;store.change(id,'approved',proof(),'','auto_approve');await publisher.flush();
 const manifest=()=>JSON.parse(fs.readFileSync(path.join(repo,'records.json'),'utf8'));assert.deepEqual(manifest().recordIds,[1]);assert.deepEqual(manifest().badgeUpdateIds,[id]);assert.equal(liveStatus(store.get(id),manifest()),'listed');assert.equal(store.get(1).first_published_at,first);
 const read=()=>{const context={};vm.runInNewContext(fs.readFileSync(path.join(repo,'data.js'),'utf8'),context);return context.NOWLOADING_RECORDS;};assert.equal(read()[0].hasTrueEndingBadge,true);assert.equal(read()[0].listedAt,first);assert.equal(read()[0].gameTime,main.gameTime);
 store.change(id,'rejected',{},'','revoke');await publisher.flush();assert.deepEqual(manifest().badgeUpdateIds,[]);assert.equal(read()[0].hasTrueEndingBadge,false);assert.equal(read()[0].listedAt,first);
});
test('ending verifier requests badge-only worker and true-ending templates',async()=>{
 const {inspectFile}=require('../src/nowloadingVerifier');let args;
 await inspectFile('/tmp/fake.mp4',{kind:'ending',trueEnding:true,execute:async(_exe,argv)=>{args=argv;return {stdout:JSON.stringify({times:[],clearBadgeFrames:[],loadingBadgeFrames:[],trueEndingBadgeFrames:[]})};}});
 assert.equal(args[args.indexOf('--kind')+1],'ending');assert.ok(args.includes('--true-ending'));
});
