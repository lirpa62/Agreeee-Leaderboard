const test=require('node:test'),assert=require('node:assert/strict');
const {createLegacyIndex}=require('../src/nowloadingLegacy');
const id='0123456789abcdef0123456789abcdef';
test('legacy records match channel IDs across categories and never infer identity from names',()=>{
 let calls=0,clock=0;
 const index=createLegacyIndex({now:()=>clock,readData:()=>{calls++;return {STREAMER_COLORS:{'이전 이름':'#abc','새 이름':'red'},RECORD_DATA:[{name:'이전 이름',channelUrl:'https://chzzk.naver.com/'+id,gameTime:'10분',tosTime:'1시간',clipUrl:'javascript:alert(1)'},{name:'같은 이름',channelUrl:'https://chzzk.naver.com/ffffffffffffffffffffffffffffffff',gameTime:'20분'},{name:'이전 이름',gameTime:'30분'}],SPEEDRUN_DATA:[{name:'새 이름',channelUrl:'https://chzzk.naver.com/'+id,gameTime:'5분',vodUrl:'https://youtu.be/example'}]};}});
 assert.equal(index.records(id)[0].color,'#aabbcc');assert.equal(index.records(id)[1].color,undefined);assert.equal(index.records(id).length,2);assert.equal(index.records(id)[0].clipUrl,undefined);assert.equal(index.records(id)[1].label,'스피드런');
 assert.equal(index.channels().length,2);assert.equal(calls,1);clock=61000;index.channels();assert.equal(calls,2);
 assert.equal(index.records('00000000000000000000000000000000').length,0);
});

test('public legacy API exposes only channel IDs and published records',async t=>{
 const express=require('express'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {createNowloading}=require('../src/nowloading');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-legacy-api-'));
 const service=createNowloading({directory,repoDir:directory,captcha:{},chzzk:{},adminOrigin:'https://admin.test',legacyIndex:{channels:()=>[id],records:channel=>channel===id?[{name:'기록',gameTime:'10분'}]:[]}});
 const app=express();app.use('/api/nowloading',service.publicRouter);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(directory,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}/api/nowloading/legacy`;
 assert.deepEqual((await (await fetch(base)).json()).channels,[id]);
 assert.equal((await (await fetch(base+'/'+id)).json()).records.length,1);
 assert.equal((await fetch(base+'/name-cannot-identify-a-channel')).status,400);
 assert.deepEqual((await (await fetch(base+'/ffffffffffffffffffffffffffffffff')).json()).records,[]);
});
