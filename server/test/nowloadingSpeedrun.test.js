const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),express=require('express');
const {validate,decide,publicRecords}=require('../src/nowloadingRules');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createNowloading}=require('../src/nowloading');
const id='1'.repeat(32),other='2'.repeat(32);
function body(extra={}){return {kind:'speedrun',streamerName:'검증',channelUrl:`https://chzzk.naver.com/${id}`,gameTime:{hours:0,minutes:19,seconds:56,hundredths:45},clearDate:'2026-01-01',isCasual:false,vodUrl:'https://youtu.be/abcdefghijk',vodStart:'0:10:00',vodEnd:'0:29:56.45',...extra};}
function payload(extra={}){const result=validate(body(extra));assert.equal(result.ok,true,JSON.stringify(result));return result.value;}
function temp(t){const p=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-speedrun-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
test('speedruns preserve hundredths, require full VOD ranges and ignore forged awards',()=>{
 const p=payload({firstClear:true,firstEnding:true,firstSpeedrun:true,hasTrueEndingBadge:true});
 assert.equal(p.centiseconds,119645);assert.equal(p.seconds,1196.45);assert.equal(p.gameTime,'0:19:56.45');assert.equal(p.vodStart,'0:10:00.00');assert.equal(p.vodEnd,'0:29:56.45');assert.equal(p.hasClearBadge,true);assert.equal(p.hasTrueEndingBadge,false);assert.equal('firstClear' in p,false);
 assert.equal(payload({gameTime:{hours:0,minutes:0,seconds:0,hundredths:1}}).centiseconds,1);
 for(const changes of [{clipUrl:'https://chzzk.naver.com/clips/abcde'},{vodUrl:''},{vodUrl:'https://chzzk.naver.com/clips/abcde'},{vodUrl:'https://youtube.com.evil.invalid/watch?v=abcdefghijk'},{vodStart:'10:00'},{vodEnd:'0:09:59'},{vodEnd:'0:10:00'},{vodStart:'-1:00:00'},{gameTime:{hours:0,minutes:1,seconds:0,hundredths:100}},{gameTime:{hours:0,minutes:1,seconds:0,hundredths:1.5}}])assert.equal(validate(body(changes)).ok,false,JSON.stringify(changes));
 assert.equal(decide(p,{approved:true,manualOnly:false}).approved,false);
});
test('first awards are unique, auditable, and follow the channel across faster records',t=>{
 const store=createStore(temp(t));t.after(()=>store.close());
 const a=store.create(payload()).id;store.change(a,'approved',{automatic:false},'checked','approve');
 assert.equal(store.firsts().speedrun.entryId,a);
 const b=store.create(payload({channelUrl:`https://chzzk.naver.com/${other}`})).id;store.change(b,'approved',{},'checked','approve');
 assert.equal(store.firsts().speedrun.entryId,a);
 assert.equal(store.setFirst('main',a,{expected:null}).ok,true);
 assert.equal(store.setFirst('main',b,{expected:null}).error,'conflict');
 assert.equal(store.setFirst('ending',a,{expected:null}).error,'ineligible');
 assert.equal(store.setFirst('main',b,{expected:a}).ok,true);assert.equal(store.firsts().main.channelId,other);
 const c=store.create(payload({gameTime:{hours:0,minutes:19,seconds:56,hundredths:44}})).id;store.change(c,'approved',{},'checked','approve');
 assert.equal(store.bestSpeedrun(id).id,c);assert.equal(store.firsts().speedrun.channelId,id);
 const records=publicRecords(store.approved(),store.firsts());assert.equal(records.find(r=>r.id===c).firstSpeedrun,true);assert.equal(records.find(r=>r.id===b).firstClear,true);
 assert.equal(store.setFirst('main',b,{remove:true,expected:b}).ok,true);assert.equal(store.firsts().main,undefined);
});
test('speedrun achievement appears after an approved run and disappears when all runs are revoked',t=>{
 const store=createStore(temp(t));t.after(()=>store.close());
 const hall={...payload(),kind:'record',seconds:5000,gameTime:'1:23:20'};delete hall.centiseconds;
 const a=store.create(hall).id;store.change(a,'approved',{},'checked','approve');
 const b=store.create(payload()).id;
 assert.equal(publicRecords(store.approved())[0].hasSpeedrun,false);
 store.change(b,'approved',{},'checked','approve');assert.equal(publicRecords(store.approved()).find(r=>r.kind==='record').hasSpeedrun,true);
 store.change(b,'rejected',{},'bad evidence','revoke');assert.equal(publicRecords(store.approved()).find(r=>r.kind==='record').hasSpeedrun,false);
});
test('speedrun API enforces strict improvement and followers, skips OCR, and protects first-award changes',async t=>{
 const dir=temp(t),store=createStore(dir);let followers=3000,ocr=0;const notices=[];
 const old=store.create(payload()).id;store.change(old,'approved',{},'checked','approve');
 const service=createNowloading({directory:dir,repoDir:dir,store,enabled:true,captcha:{verify:async()=>({ok:true})},chzzk:{getChannelById:async()=>({channelId:id,followerCount:followers})},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}},notifySubmission:(p,s)=>notices.push(s),notifyStatus:()=>{},verifier:async()=>{ocr++;return {approved:true};}});
 const app=express();app.use(express.json());app.use('/api/nowloading',service.publicRouter);app.use('/api/admin/nowloading',(req,res,next)=>req.get('x-admin')==='yes'?next():res.sendStatus(401),service.adminRouter);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));service.close();});const base=`http://127.0.0.1:${server.address().port}`;
 const post=(url,data,admin=false)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...(admin?{'x-admin':'yes',Origin:'http://admin.test'}:{})},body:JSON.stringify(data)});
 assert.equal((await(await fetch(base+'/api/nowloading/speedrun/'+id)).json()).best.centiseconds,119645);
 for(const hundredths of [45,46])assert.equal((await post('/api/nowloading/submissions',body({gameTime:{hours:0,minutes:19,seconds:56,hundredths}}))).status,409);
 const faster=body({gameTime:{hours:0,minutes:19,seconds:56,hundredths:44}});
 followers=2999;assert.equal((await post('/api/nowloading/submissions',faster)).status,400);followers=null;assert.equal((await post('/api/nowloading/submissions',faster)).status,503);followers=3000;
 const response=await post('/api/nowloading/submissions',faster);assert.equal(response.status,202);const created=await response.json();assert.equal(created.status,'review');assert.equal(store.get(created.id).status,'review');assert.equal(ocr,0);assert.equal(notices.length,1);assert.equal(notices[0].status,'review');
 assert.equal((await post(`/api/admin/nowloading/entries/${created.id}/retry`,{confirmed:true},true)).status,400);
 const before=store.get(created.id);assert.equal((await post(`/api/admin/nowloading/entries/${created.id}/approve`,{confirmed:true,version:editVersion(before)},true)).status,200);
 const editing=store.get(created.id);const edited=await post(`/api/admin/nowloading/entries/${created.id}/edit`,{confirmed:true,version:editVersion(editing),changes:{gameTime:{hours:0,minutes:19,seconds:56,hundredths:43},vodStart:'0:10:01',vodEnd:'0:29:57.43'}},true);assert.equal(edited.status,200);assert.equal(store.get(created.id).payload.centiseconds,119643);assert.equal(store.get(created.id).payload.vodStart,'0:10:01.00');
 const row=store.get(created.id),award={confirmed:true,version:editVersion(row),expected:null};
 assert.equal((await post(`/api/admin/nowloading/entries/${row.id}/first/main`,award)).status,401);
 assert.equal((await post(`/api/admin/nowloading/entries/${row.id}/first/main`,award,true)).status,200);
 assert.equal(store.firsts().main.channelId,id);
 const third=store.create(payload({gameTime:{hours:0,minutes:19,seconds:56,hundredths:42}})).id;store.change(third,'review',{},'review','manual_review');
 const oldRow=store.get(old);store.edit(old,{...oldRow.payload,centiseconds:119641,seconds:1196.41,gameTime:'0:19:56.41'},editVersion(oldRow),'corrected timing');
 assert.equal((await post(`/api/admin/nowloading/entries/${third}/approve`,{confirmed:true},true)).status,409);assert.equal(store.get(third).status,'review');
});
