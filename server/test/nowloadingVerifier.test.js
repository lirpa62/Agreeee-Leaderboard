const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const {inspectFile}=require('../src/nowloadingVerifier');
const {decide,validate}=require('../src/nowloadingRules');
const {createNowloading}=require('../src/nowloading');
const {createStore}=require('../src/nowloadingStore');
const output={times:[],clearBadgeFrames:[],loadingBadgeFrames:[]};
test('inspection passes only the league to OCR and preserves the existing 240 second cap',async()=>{
  let received;
  const result=await inspectFile('/tmp/fixture.mp4',{kind:'shortcut',execute:async(...args)=>{received=args;return {stdout:JSON.stringify(output)};}});
  assert.deepEqual(result,output);assert.equal(received[2].timeout,240000);
  const args=received[1];assert.equal(args[args.indexOf('--kind')+1],'shortcut');assert.equal(args.at(-1),'/tmp/fixture.mp4');
});
test('parent timeout becomes a typed safe error without exposing a command or server path',async()=>{
  const failure=Object.assign(new Error('Command failed: python3 /home/ubuntu/private.py'),{killed:true,signal:'SIGTERM',stdout:'',stderr:''});
  await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>{throw failure;}}),error=>error.code==='OCR_TIMEOUT'&&error.details.signal==='SIGTERM'&&!/Command|python3|\/home\//.test(error.message));
});
test('worker timeouts and other process failures retain structured diagnostics safely',async()=>{
  for(const [workerError,code] of [['TimeoutExpired','OCR_TIMEOUT'],['ValueError','OCR_PROCESS_FAILED']]){
    const failure=Object.assign(new Error('internal command'),{code:1,stdout:JSON.stringify({error:workerError}),signal:null});
    await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>{throw failure;}}),error=>error.code===code&&error.details.workerError===workerError);
  }
  await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>({stdout:'invalid'})}),error=>error.code==='OCR_INVALID_OUTPUT');
  await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>({stdout:JSON.stringify({times:[]})})}),error=>error.code==='OCR_INVALID_OUTPUT');
});
test('execution errors do not claim absent badges and cannot approve even otherwise matching evidence',()=>{
  const p={kind:'shortcut',seconds:3546,channelId:'channel',isRetry:false,hasTrueEndingBadge:false};
  const report={channelId:'channel',followers:4046,nameMatch:true,error:'failure',errorCode:'OCR_TIMEOUT',times:[],loadingBadgeFrames:[]};
  const failed=decide(p,report);assert.equal(failed.approved,false);assert.equal(failed.needsBadgeClip,false);assert.equal(failed.reasons.length,1);assert.match(failed.reasons[0],/제한 시간/);assert.doesNotMatch(failed.reasons[0],/배지.*추가|로딩 시간을/);
  assert.equal(decide(p,{...report,times:[{frame:'a',seconds:3546},{frame:'b',seconds:3546}],loadingBadgeFrames:[{frame:'a'},{frame:'b'}]}).approved,false);
  const missing=decide(p,{...report,error:null,errorCode:null});assert.equal(missing.needsBadgeClip,true);assert.match(missing.reasons.join(' '),/배지.*추가/);
});
test('old stored execution failures get an accurate public status without rewriting history or manual notes',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-failed-inspection-')),store=createStore(dir);
  const checked=validate({kind:'shortcut',streamerName:'실패 안내 검증',channelUrl:'https://chzzk.naver.com/0123456789abcdef0123456789abcdef',gameTime:{hours:0,minutes:59,seconds:6},clearDate:'2026-01-01',isShortcut:true,isCasual:false,hasClearBadge:false,clipUrl:'https://chzzk.naver.com/clips/bsCqnpt7gI'});assert.equal(checked.ok,true);
  const id=store.create(checked.value).id;
  const legacy={error:'Command failed: nice python3 /home/ubuntu/private.py',needsBadgeClip:true};store.change(id,'review',legacy,'배지 클립을 추가해 주세요.','manual_review');
  const service=createNowloading({notifyStatus:()=>{},directory:dir,repoDir:dir,store,enabled:false,chzzk:{},captcha:{},publisher:{flush:async()=>{}}});
  const app=express();app.use(service.publicRouter);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.on('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();fs.rmSync(dir,{recursive:true,force:true});});
  const read=async()=>await(await fetch(`http://127.0.0.1:${server.address().port}/submissions/${id}`)).json();
  let entry=(await read()).entry;assert.equal(entry.needsBadgeClip,false);assert.match(entry.message,/같은 클립으로 다시 자동 판독/);assert.doesNotMatch(entry.message,/배지 클립|Command|\/home\//);
  assert.deepEqual(store.get(id).report,legacy);assert.equal(store.get(id).note,'배지 클립을 추가해 주세요.');
  store.change(id,'review',{...legacy,adminEdited:true},'관리자가 직접 확인 중입니다.','edit');entry=(await read()).entry;assert.equal(entry.message,'관리자가 직접 확인 중입니다.');
  store.change(id,'review',{error:'safe timeout',errorCode:'OCR_TIMEOUT',needsBadgeClip:false},'자동 판독 제한 시간을 초과했습니다.','manual_review');entry=(await read()).entry;assert.match(entry.message,/제한 시간/);assert.equal(entry.needsBadgeClip,false);
});

test('trusted OCR Python override remains a single argument with the same time cap',async()=>{
  const previous=process.env.NOWLOADING_OCR_PYTHON;let received;
  try {
    process.env.NOWLOADING_OCR_PYTHON='/opt/ocr runtime/bin/python';
    await inspectFile('/tmp/fixture.mp4',{execute:async(...args)=>{received=args;return {stdout:JSON.stringify(output)};}});
    assert.equal(received[0],'nice');assert.equal(received[1][2],'/opt/ocr runtime/bin/python');assert.equal(received[2].timeout,240000);
  } finally {if(previous===undefined)delete process.env.NOWLOADING_OCR_PYTHON;else process.env.NOWLOADING_OCR_PYTHON=previous;}
});
