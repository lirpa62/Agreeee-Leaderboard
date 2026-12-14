const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const express=require('express');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {validate,publicRecords}=require('../src/nowloadingRules');
const {createNowloading}=require('../src/nowloading');
const channelId='a'.repeat(32),listedAt='2026-12-14T15:42:53.775Z';
function payload(extra={}){
 const checked=validate({kind:'speedrun',streamerName:'보정 검증',channelUrl:`https://chzzk.naver.com/${channelId}`,gameTime:{hours:0,minutes:35,seconds:44,hundredths:54},clearDate:'2026-12-12',isCasual:false,vodUrl:'https://youtu.be/abcdefghijk',vodStart:'0:00:00',vodEnd:'0:36:00',...extra});
 assert.equal(checked.ok,true,JSON.stringify(checked));return checked.value;
}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nl-timing-')),store=createStore(dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});return {dir,store};}
test('a timing correction keeps identity, first publication, awards and improvement count; the next personal best clears its note',t=>{
 const {store}=fixture(t),id=store.create(payload()).id;
 store.change(id,'approved',{},'확인','approve');store.published(store.publication().revision,[{id,listedAt}]);
 const before=store.get(id),firsts=store.firsts();
 const corrected={...before.payload,seconds:2145.54,centiseconds:214554,gameTime:'0:35:45.54',speedrunTimingCorrection:true};
 store.edit(id,corrected,editVersion(before),'측정 기준 통일에 따른 보정');
 let [row]=publicRecords(store.approved(),store.firsts());
 assert.equal(row.id,id);assert.equal(row.listedAt,listedAt);assert.equal(row.centiseconds,214554);assert.equal(row.speedrunTimingCorrection,true);assert.equal(row.speedrunUpdateCount,0);assert.deepEqual(store.firsts(),firsts);
 const next=store.create(payload({gameTime:{hours:0,minutes:35,seconds:40,hundredths:0},speedrunTimingCorrection:true})).id;
 assert.equal(store.get(next).payload.speedrunTimingCorrection,undefined,'public submissions cannot forge the administrator marker');
 store.change(next,'approved',{},'새 경신','approve');
 [row]=publicRecords(store.approved(),store.firsts());
 assert.equal(row.id,next);assert.equal(row.speedrunTimingCorrection,undefined);assert.equal(row.speedrunUpdateCount,1);assert.equal(row.speedrunPrevious.centiseconds,214554);
 assert.equal(store.get(id).payload.speedrunTimingCorrection,true,'the audited historical entry stays intact');
});
test('maintenance access does not requeue active OCR jobs',t=>{
 const {dir,store}=fixture(t),id=store.create(payload()).id;store.claim();assert.equal(store.get(id).status,'processing');
 const maintenance=createStore(dir,{recoverProcessing:false});assert.equal(maintenance.get(id).status,'processing');maintenance.close();assert.equal(store.get(id).status,'processing');
 const recovered=createStore(dir);assert.equal(recovered.get(id).status,'queued');recovered.close();
});
test('only authenticated administrator edits can set the marker and ordinary edits preserve it',async t=>{
 const {dir,store}=fixture(t),id=store.create(payload()).id;store.change(id,'approved',{},'確認','approve');
 const service=createNowloading({directory:dir,repoDir:dir,store,enabled:false,chzzk:{},captcha:{},adminOrigin:'http://admin.test',publisher:{flush:async()=>{}}});
 const app=express();app.use(express.json());app.use('/admin',(req,res,next)=>req.get('x-test-admin')==='yes'?next():res.sendStatus(401),service.adminRouter);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));service.close();});
 const url=`http://127.0.0.1:${server.address().port}/admin/entries/${id}/edit`;
 const post=(changes,auth='yes')=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-test-admin':auth,Origin:'http://admin.test'},body:JSON.stringify({confirmed:true,version:editVersion(store.get(id)),changes})});
 assert.equal((await post({speedrunTimingCorrection:true},'no')).status,401);
 assert.equal((await post({speedrunTimingCorrection:'yes'})).status,400);
 assert.equal((await post({speedrunTimingCorrection:true,kind:'record'})).status,400);
 assert.equal((await post({speedrunTimingCorrection:true,gameTime:{hours:0,minutes:35,seconds:45,hundredths:54}})).status,200);
 assert.equal(store.get(id).payload.speedrunTimingCorrection,true);
 assert.equal((await post({vodUrl:'https://youtu.be/lmnopqrstuv'})).status,200);assert.equal(store.get(id).payload.speedrunTimingCorrection,true);
 assert.equal((await post({speedrunTimingCorrection:false})).status,200);assert.equal(store.get(id).payload.speedrunTimingCorrection,undefined);
});
