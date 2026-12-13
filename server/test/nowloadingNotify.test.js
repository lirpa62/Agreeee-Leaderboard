const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');

test('NowLoading Discord payload includes evidence and manual review state without mentions',async()=>{
  const sent=[],module={exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/notify'),'utf8'),{module,process:{env:{DISCORD_WEBHOOK_URL:'https://webhook.invalid/test',ADMIN_PUBLIC_URL:'https://admin.test/admin/'}},URL,Buffer,Blob,FormData,AbortController,setTimeout,clearTimeout,console,fetch:async(url,options)=>{sent.push({url,payload:JSON.parse(options.body)});return {ok:true,status:204};}});
  module.exports.notifyNowloadingSubmission({streamerName:'@everyone 테스트',kind:'shortcut',gameTime:'2:00:27',clearDate:'2026-01-01',channelUrl:'https://chzzk.naver.com/'+ 'a'.repeat(32),vodUrl:'https://chzzk.naver.com/video/12345'},{id:42,status:'review'});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(sent.length,1);const payload=sent[0].payload;
  assert.deepEqual(payload.allowed_mentions.parse,[]);const embed=payload.embeds[0];
  assert.equal(embed.url,'https://admin.test/admin/nowloading.html?entry=42');assert.match(embed.title,/#42/);
  assert.equal(embed.fields.find(field=>field.name==='리그').value,'풍선컵');
  assert.equal(embed.fields.find(field=>field.name==='처리 상태').value,'관리자 수동 승인 대기');
  assert.equal(embed.fields.find(field=>field.name==='다시보기').value,'https://chzzk.naver.com/video/12345');
});

function notificationHarness({enabled=true,fail=false}={}) {
  const sent=[],module={exports:{}};let clock=Date.now();
  class Clock extends Date{static now(){clock+=2000;return clock;}}
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/notify'),'utf8'),{module,process:{env:{DISCORD_WEBHOOK_URL:enabled?'https://webhook.invalid/test':'',ADMIN_PUBLIC_URL:'https://admin.test/admin/'}},Date:Clock,URL,Buffer,Blob,FormData,AbortController,setTimeout,clearTimeout,console:{warn(){}},fetch:async(url,options)=>{sent.push(JSON.parse(options.body));if(fail)throw new Error('offline');return {ok:true,status:204};}});
  return {notify:module.exports,sent};
}
test('NowLoading result notifications distinguish auto approval and manual review and include safe evidence links',async()=>{
  const {notify,sent}=notificationHarness();
  const sub={streamerName:'@everyone 검증',kind:'record',gameTime:'0:59:06',clearDate:'2026-01-01',channelUrl:'https://chzzk.naver.com/'+ 'a'.repeat(32),clipUrl:'https://chzzk.naver.com/clips/fixtureClip',badgeClipUrl:'https://chzzk.naver.com/clips/badgeClip',vodUrl:'https://youtu.be/fixture'};
  notify.notifyNowloadingResult(sub,{id:1,status:'approved',message:'시간·배지·채널·팔로워 검증 통과'});
  notify.notifyNowloadingResult(sub,{id:2,status:'review',message:'배지를 확인하지 못해 관리자 검토가 필요합니다.'});
  notify.notifyNowloadingResult(sub,{id:3,status:'processing'});
  await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,2);
  assert.match(sent[0].embeds[0].title,/자동 승인 #1/);assert.match(sent[1].embeds[0].title,/관리자 승인 필요 #2/);assert.notEqual(sent[0].embeds[0].color,sent[1].embeds[0].color);
  for(const payload of sent){
    assert.deepEqual(payload.allowed_mentions.parse,[]);const embed=payload.embeds[0];assert.equal(embed.url,`https://admin.test/admin/nowloading.html?entry=${payload===sent[0]?1:2}`);
    assert.equal(embed.fields.find(field=>field.name==='로딩에 쓴 시간').value,'0:59:06');
    for(const label of ['채널','클립','배지 추가 클립','다시보기'])assert.ok(embed.fields.find(field=>field.name===label));
  }
  assert.match(sent[0].embeds[0].fields.find(field=>field.name==='처리 상태').value,/반영 대기/);
  assert.match(sent[1].embeds[0].fields.find(field=>field.name==='판독·검토 안내').value,/관리자 검토/);
});
test('VOD intake is one explicit manual-review alert, long reasons are bounded, and missing config disables delivery',async()=>{
  const {notify,sent}=notificationHarness();
  const sub={streamerName:'검증',kind:'shortcut',gameTime:'1:00:00',clearDate:'2026-01-01',vodUrl:'https://youtu.be/fixture'};
  notify.notifyNowloadingSubmission(sub,{id:1,status:'review'});
  notify.notifyNowloadingResult(sub,{id:2,status:'review',message:'긴 사유'.repeat(1000)});
  await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,2);assert.match(sent[0].embeds[0].title,/관리자 승인 필요/);
  assert.match(sent[0].embeds[0].fields.find(field=>field.name==='판독·검토 안내').value,/다시보기만/);
  assert.ok(sent[1].embeds[0].fields.every(field=>field.value.length<=1024));
  const disabled=notificationHarness({enabled:false});disabled.notify.notifyNowloadingResult(sub,{id:1,status:'approved'});await new Promise(resolve=>setTimeout(resolve,20));assert.equal(disabled.sent.length,0);
});
test('Discord network failure does not break the subsequent result notification queue',async()=>{
  const {notify,sent}=notificationHarness({fail:true});
  notify.notifyNowloadingResult({},{id:1,status:'review'});notify.notifyNowloadingResult({},{id:2,status:'approved'});
  await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,2);
});


test('clip-based manual retry intake announces the actual comparison reason once',async()=>{
  const {notify,sent}=notificationHarness();
  notify.notifyNowloadingSubmission({kind:'record',isRetry:true,clipUrl:'https://chzzk.naver.com/clips/fixtureClip'},{id:45,status:'review',message:'풍선컵 기록과 같거나 짧아 관리자 수동 판정을 기다립니다.'});
  await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,1);
  const embed=sent[0].embeds[0];assert.match(embed.title,/관리자 승인 필요/);
  const reason=embed.fields.find(field=>field.name==='판독·검토 안내').value;
  assert.match(reason,/풍선컵.*수동 판정/);assert.doesNotMatch(reason,/다시보기만/);
});

function uploadHarness(responses=[]) {
 const sent=[],module={exports:{}};let clock=Date.now();
 class Clock extends Date{static now(){clock+=2000;return clock;}}
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/notify'),'utf8'),{module,process:{env:{DISCORD_WEBHOOK_URL:'https://webhook.invalid/test?thread_id=123',ADMIN_PUBLIC_URL:'https://admin.test/admin/'}},Date:Clock,URL,Buffer,Blob,FormData,AbortController,setTimeout,clearTimeout,console:{warn(){}},fetch:async(url,options)=>{const form=options.body instanceof FormData;sent.push({url,options,form,payload:JSON.parse(form?options.body.get('payload_json'):options.body)});const status=responses.shift()||200;return {ok:status<400,status};}});
 return {notify:module.exports,sent};
}
const preview={kind:'time',frame:'fixtureClip:main-0001.png',recognized:true,data:Buffer.from([255,216,255,217])};
test('review uploads cropped images with follower snapshot and a navigation-only button',async()=>{
 const {notify,sent}=uploadHarness();
 notify.notifyNowloadingResult({gameTime:'1:00:00'},{id:42,status:'review',report:{followers:3456,channelCheckedAt:'2026-12-13T10:00:00.000Z',times:[{text:'1:00:00',frame:'one'},{text:'1:00:00',frame:'two'}],clearBadgeFrames:[{frame:'badge'}]},images:[preview,{...preview,kind:'badges',frame:'fixtureClip:end-0001.png'}]});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,1);
 const request=sent[0],payload=request.payload;assert.equal(request.form,true);assert.equal(request.options.headers,undefined);
 assert.equal(new URL(request.url).searchParams.get('with_components'),'true');assert.equal(new URL(request.url).searchParams.get('thread_id'),'123');
 assert.equal(payload.attachments.length,2);assert.equal(payload.embeds.length,3);assert.equal(payload.embeds[1].image.url,'attachment://review-1.jpg');
 assert.deepEqual(Buffer.from(await request.options.body.get('files[0]').arrayBuffer()),preview.data);
 const fields=payload.embeds[0].fields;assert.match(fields.find(row=>row.name==='팔로워').value,/3,456명.*충족/);assert.match(fields.find(row=>row.name==='팔로워 조회 시각').value,/19:00:00/);assert.match(fields.find(row=>row.name==='OCR 인식 시간').value,/1:00:00.*2개/);
 const button=payload.components[0].components[0];assert.equal(button.style,5);assert.equal(button.label,'관리자 페이지에서 검토');assert.equal(button.url,'https://admin.test/admin/nowloading.html?entry=42');assert.equal(button.custom_id,undefined);assert.deepEqual(payload.allowed_mentions.parse,[]);
});
test('invalid images and missing followers are explicit without serializing raw reports or secrets',async()=>{
 const {notify,sent}=uploadHarness();notify.notifyNowloadingResult({},{id:43,status:'review',report:{followers:null,error:'private command /home/ubuntu/secret',token:'secret-token'},images:[{...preview,frame:'../../secret'}]});
 await new Promise(resolve=>setTimeout(resolve,20));const payload=sent[0].payload;assert.equal(sent[0].form,false);assert.match(payload.embeds[0].footer.text,/이미지가 없습니다/);assert.match(payload.embeds[0].fields.find(row=>row.name==='팔로워').value,/조회하지 못함/);assert.doesNotMatch(JSON.stringify(payload),/secret|\/home\/|private command/);
});
test('rejected image upload falls back once to the same review alert without attachments',async()=>{
 const {notify,sent}=uploadHarness([413,200]);notify.notifyNowloadingResult({},{id:44,status:'review',images:[preview]});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,2);assert.equal(sent[0].form,true);assert.equal(sent[1].form,false);assert.equal(sent[1].payload.embeds.length,1);assert.equal(sent[1].payload.attachments,undefined);assert.match(sent[1].payload.embeds[0].footer.text,/전송에 실패/);assert.equal(sent[1].payload.components[0].components[0].style,5);
});
test('automatic approvals send the snapshot but omit image uploads',async()=>{
 const {notify,sent}=uploadHarness();notify.notifyNowloadingResult({},{id:45,status:'approved',report:{followers:2999,channelCheckedAt:'2026-12-13T10:00:00Z'},images:[preview]});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent[0].form,false);assert.equal(sent[0].payload.embeds.length,1);assert.match(sent[0].payload.embeds[0].fields.find(row=>row.name==='팔로워').value,/기준 미달/);
});

test('casual mode review includes the detected title crop and keeps the authenticated review link',async()=>{
 const {notify,sent}=uploadHarness();
 notify.notifyNowloadingResult({kind:'record',gameTime:'1:00:00'},{id:46,status:'review',message:'캐주얼 모드 표시로 관리자 확인 대기',report:{followers:5000,casualModeFrames:[{text:'カジュアルモード',frame:'clip:main-0001.png'}]},images:[{...preview,kind:'mode'}]});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(sent.length,1);const payload=sent[0].payload;
 assert.equal(sent[0].form,true);assert.match(payload.embeds[1].title,/게임 모드 표시 판독 화면/);assert.match(payload.embeds[0].fields.find(row=>row.name==='게임 모드 표시').value,/캐주얼 모드/);
 assert.equal(payload.components[0].components[0].style,5);assert.match(payload.components[0].components[0].url,/entry=46/);assert.deepEqual(payload.allowed_mentions.parse,[]);
});
