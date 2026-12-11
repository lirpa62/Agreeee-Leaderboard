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
 const service=createNowloading({notifyStatus:()=>{},directory,repoDir:directory,captcha:{},chzzk:{},adminOrigin:'https://admin.test',legacyIndex:{channels:()=>[id],records:channel=>channel===id?[{name:'기록',gameTime:'10분'}]:[]}});
 const app=express();app.use('/api/nowloading',service.publicRouter);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(directory,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}/api/nowloading/legacy`;
 assert.deepEqual((await (await fetch(base)).json()).channels,[id]);
 assert.equal((await (await fetch(base+'/'+id)).json()).records.length,1);
 assert.equal((await fetch(base+'/name-cannot-identify-a-channel')).status,400);
 assert.deepEqual((await (await fetch(base+'/ffffffffffffffffffffffffffffffff')).json()).records,[]);
});


test('legacy placements reproduce combined hall, independent retry/cup and full speedrun rankings',()=>{
 const ids=['a','b','c','d','e'].map(letter=>letter.repeat(32)),url=i=>'https://chzzk.naver.com/'+ids[i];
 const index=createLegacyIndex({readData:()=>({
  RECORD_DATA:[{name:'A',channelUrl:url(0),gameTime:'30분',tosTime:'1시간'},{name:'B',channelUrl:url(1),gameTime:'20분',tosTime:'10분'},{name:'C',channelUrl:url(2),gameTime:'20분',tosTime:'10분'}],
  RETRY_DATA:[{name:'D*',channelUrl:url(3),gameTime:'10분',tosTime:'10분'}],
  SHORTCUT_DATA:[{name:'A🎈',channelUrl:url(0),gameTime:'2분',tosTime:'2분'},{name:'E🎈',channelUrl:url(4),gameTime:'1분',tosTime:'2분'}],
  SPEEDRUN_DATA:[{name:'A',channelUrl:url(0),gameTime:'7분'},{name:'A',channelUrl:url(0),gameTime:'5분 0.12초'},{name:'B',channelUrl:url(1),gameTime:'25분'}],
 })});
 const hall=index.records(ids[0]).find(row=>row.category==='RECORD_DATA').ranking;
 assert.equal(hall.rank,4);assert.equal(hall.total,4);assert.equal(hall.metric,'total');assert.equal(hall.current.time,'1시간 30분');assert.equal(hall.previous.name,'C');assert.equal(hall.next,null);
 const middle=index.records(ids[1]).find(row=>row.category==='RECORD_DATA').ranking;
 assert.equal(middle.rank,2);assert.equal(middle.previous.name,'D*');assert.equal(middle.next.name,'C');assert.equal(middle.next.rank,3); // 전작은 동점에도 순차 번호를 표시합니다.
 const retry=index.records(ids[3])[0].ranking;assert.equal(retry.rank,1);assert.equal(retry.total,1);assert.equal(retry.previous,null);assert.equal(retry.next,null);
 const cup=index.records(ids[0]).find(row=>row.category==='SHORTCUT_DATA').ranking;assert.equal(cup.rank,2);assert.equal(cup.previous.name,'E🎈');assert.equal(cup.current.time,'4분');
 const attempts=index.records(ids[0]).filter(row=>row.category==='SPEEDRUN_DATA');assert.equal(attempts.length,2);
 assert.equal(attempts[0].ranking.currentRecord,false);assert.equal(attempts[1].ranking.currentRecord,true);
 const speed=attempts[0].ranking;assert.equal(speed.total,4);assert.equal(speed.rank,1);assert.equal(speed.metric,'game');assert.equal(speed.current.time,'5분 0.12초');assert.equal(speed.next.name,'D*');
 const override=index.records(ids[1]).find(row=>row.category==='SPEEDRUN_DATA').ranking;assert.equal(override.rank,4);assert.equal(override.current.time,'25분'); // 명시적 스피드런은 전작 UI와 같이 기본 기록을 덮어씁니다.
});

test('legacy ranking includes public rows without channel links and handles single records and missing times',()=>{
 let data={RECORD_DATA:[{name:'No link',gameTime:'1분',tosTime:'2분'},{name:'Target',channelUrl:'https://chzzk.naver.com/'+id,gameTime:'2분',tosTime:'2분'}]};
 let clock=0;const index=createLegacyIndex({now:()=>clock,readData:()=>data});
 const ranking=index.records(id)[0].ranking;assert.equal(ranking.rank,2);assert.equal(ranking.total,2);assert.equal(ranking.previous.name,'No link');assert.equal(ranking.previous.channelUrl,undefined);
 data={RECORD_DATA:[{name:'Target',channelUrl:'https://chzzk.naver.com/'+id,gameTime:'bad time'}]};clock=61000;assert.equal(index.records(id)[0].ranking,undefined);
 data={RECORD_DATA:[{name:'Only',channelUrl:'https://chzzk.naver.com/'+id,gameTime:'1분'}]};clock=122000;assert.equal(index.records(id)[0].ranking.rank,1);assert.equal(index.records(id)[0].ranking.next,null);
});

test('neighbor clips follow each ranked record and the winning speedrun attempt, not just the channel',()=>{
 const a='a'.repeat(32),b='b'.repeat(32),url=id=>'https://chzzk.naver.com/'+id,clip=id=>'https://chzzk.naver.com/clips/'+id;
 const index=createLegacyIndex({readData:()=>({
  RECORD_DATA:[{name:'A',channelUrl:url(a),gameTime:'10분',tosTime:'1분',clipUrl:clip('hallA')},{name:'B',channelUrl:url(b),gameTime:'20분',tosTime:'1분',clipUrl:clip('hallB')}],
  SHORTCUT_DATA:[{name:'A🎈',channelUrl:url(a),gameTime:'1분',clipUrl:clip('cupA')},{name:'B🎈',channelUrl:url(b),gameTime:'2분',clipUrl:clip('cupB')}],
  SPEEDRUN_DATA:[{name:'A',channelUrl:url(a),gameTime:'7분',clipUrl:clip('oldSpeedA')},{name:'A',channelUrl:url(a),gameTime:'5분',clipUrl:clip('bestSpeedA')},{name:'B',channelUrl:url(b),gameTime:'12분',clipUrl:clip('speedB')}],
 })});
 const rows=index.records(a),hall=rows.find(row=>row.category==='RECORD_DATA').ranking,cup=rows.find(row=>row.category==='SHORTCUT_DATA').ranking;
 assert.equal(hall.current.clipUrl,clip('hallA'));assert.equal(hall.next.clipUrl,clip('hallB'));
 assert.equal(cup.current.clipUrl,clip('cupA'));assert.equal(cup.next.clipUrl,clip('cupB'));
 const earlier=rows.find(row=>row.category==='SPEEDRUN_DATA'&&row.gameTime==='7분');
 assert.equal(earlier.clipUrl,clip('oldSpeedA'));assert.equal(earlier.ranking.currentRecord,false);assert.equal(earlier.ranking.current.clipUrl,clip('bestSpeedA'));assert.equal(earlier.ranking.next.clipUrl,clip('speedB'));
});
test('neighbor clip exposure permits safe public evidence without a channel link and rejects unsafe URLs',()=>{
 const url='https://chzzk.naver.com/'+id;
 const index=createLegacyIndex({readData:()=>({RECORD_DATA:[
  {name:'No channel',gameTime:'1분',clipUrl:'https://chzzk.naver.com/clips/publicEvidence'},
  {name:'Target',channelUrl:url,gameTime:'2분',clipUrl:'javascript:alert(1)',privateNote:'secret'},
  {name:'Credentials',gameTime:'3분',clipUrl:'https://user:password@chzzk.naver.com/clips/unsafe'},
 ]})});
 const ranking=index.records(id)[0].ranking;
 assert.equal(ranking.previous.clipUrl,'https://chzzk.naver.com/clips/publicEvidence');assert.equal(ranking.previous.channelUrl,undefined);
 assert.equal(ranking.current.clipUrl,undefined);assert.equal(ranking.next.clipUrl,undefined);assert.equal(ranking.current.privateNote,undefined);
 assert.doesNotMatch(JSON.stringify(ranking),/javascript:|password|privateNote/);
});
