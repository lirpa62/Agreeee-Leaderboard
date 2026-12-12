const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {download,mediaInfo,verify}=require('../src/nowloadingVerifier');
const {decide}=require('../src/nowloadingRules');
const owner='a'.repeat(32),url='https://video.pstatic.net/fixture.mp4?private=never-show';
const noWait=async milliseconds=>assert.equal(milliseconds,500);
async function target(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'nowloading-network-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return path.join(root,'clip.mp4');}
function metadata(input){
  if(String(input).includes('/detail?'))return Response.json({content:{videoId:'video',duration:115,optionalProperty:{ownerChannel:{channelId:owner}}}});
  const representation={'@id':'PD_720','@height':720,BaseURL:[url]};
  const playback={MPD:[{Period:[{AdaptationSet:[{Representation:[representation]}]}]}]};
  return Response.json({body:{card:{content:{mediaId:'video',vod:{playback}}}}});
}
test('transient metadata timeout retries once and retains source owner/domain checks',async()=>{
  let calls=0,waits=0;
  const source=await mediaInfo('fixture123',{wait:async n=>{waits++;await noWait(n);},fetchImpl:async(input,options)=>{
    calls++;assert.equal(options.redirect,'error');assert.ok(options.signal);
    if(calls===1)throw new DOMException('never-show','TimeoutError');return metadata(input);
  }});
  assert.equal(calls,3);assert.equal(waits,1);assert.equal(source.channelId,owner);assert.equal(source.duration,115);assert.equal(source.url,url);
});
test('metadata retry is bounded and reports safe stage/attempt diagnostics',async()=>{
  let calls=0;
  await assert.rejects(mediaInfo('fixture123',{wait:noWait,fetchImpl:async()=>{calls++;throw new DOMException(url,'TimeoutError');}}),error=>{
    assert.equal(error.code,'CLIP_METADATA_TIMEOUT');assert.deepEqual(error.details,{stage:'metadata',attempts:2});assert.doesNotMatch(error.message,/never-show|https:/);return true;
  });assert.equal(calls,2);
});
test('metadata permanent HTTP failure is not retried',async()=>{
  let calls=0;await assert.rejects(mediaInfo('fixture123',{wait:async()=>assert.fail('must not retry'),fetchImpl:async()=>{calls++;return new Response('missing',{status:404});}}),error=>error.code==='CLIP_METADATA_FAILED'&&error.details.status===404&&error.details.attempts===1);assert.equal(calls,1);
});
test('successful metadata retry still rejects non-HTTPS or unrelated media sources',async()=>{
  for(const invalid of ['http://video.pstatic.net/file.mp4','https://example.com/file.mp4','https://video.pstatic.net/file.txt']){
    await assert.rejects(mediaInfo('fixture123',{fetchImpl:async(input)=>{
      const response=metadata(input);if(String(input).includes('/detail?'))return response;
      const data=await response.json();data.body.card.content.vod.playback.MPD[0].Period[0].AdaptationSet[0].Representation[0].BaseURL=[invalid];return Response.json(data);
    }}),/허용된 영상 원본/);
  }
});
test('download retries reset the partial file and enforce a fresh timeout on every attempt',async t=>{
  const file=await target(t);let calls=0;
  const outcome=await download(url,file,{timeoutMs:10,wait:noWait,fetchImpl:async(input,options)=>{
    assert.equal(input,url);assert.equal(options.redirect,'error');calls++;
    if(calls>1)return new Response('COMPLETE');
    return new Response(new ReadableStream({start(controller){
      controller.enqueue(Buffer.from('PARTIAL-'));
      const timer=setTimeout(()=>controller.close(),100);
      options.signal.addEventListener('abort',()=>{clearTimeout(timer);controller.error(options.signal.reason);},{once:true});
    }}));
  }});
  assert.deepEqual(outcome,{bytes:8,attempts:2});assert.equal(await fs.readFile(file,'utf8'),'COMPLETE');assert.equal(calls,2);
});
test('second download timeout cleans partial files and exposes no signed URL',async t=>{
  const file=await target(t);let calls=0;
  await assert.rejects(download(url,file,{wait:noWait,fetchImpl:async()=>{calls++;return {
    ok:true,headers:new Headers(),body:{async *[Symbol.asyncIterator](){yield Buffer.from('PARTIAL');throw new DOMException(url,'TimeoutError');}}
  };}}),error=>error.code==='CLIP_DOWNLOAD_TIMEOUT'&&error.details.attempts===2&&!error.message.includes('never-show'));
  assert.equal(calls,2);await assert.rejects(fs.access(file));
});
test('retryable upstream response is cancelled and retried once',async t=>{
  const file=await target(t);let calls=0,cancelled=0;
  const result=await download(url,file,{wait:noWait,fetchImpl:async()=>{
    if(++calls===1)return {ok:false,status:503,body:{cancel:async()=>{cancelled++;}}};return new Response('VIDEO');
  }});
  assert.equal(result.attempts,2);assert.equal(cancelled,1);assert.equal(await fs.readFile(file,'utf8'),'VIDEO');
});
test('permanent download HTTP errors never retry or create a target file',async t=>{
  const file=await target(t);let calls=0;
  await assert.rejects(download(url,file,{wait:async()=>assert.fail('must not retry'),fetchImpl:async()=>{calls++;return new Response('missing',{status:404});}}),error=>error.code==='CLIP_DOWNLOAD_FAILED'&&error.details.status===404);
  assert.equal(calls,1);await assert.rejects(fs.access(file));
});
test('download never deletes or overwrites a pre-existing target',async t=>{
  const file=await target(t);await fs.writeFile(file,'EXISTING');let cancelled=0;
  await assert.rejects(download(url,file,{wait:async()=>assert.fail('must not retry'),fetchImpl:async()=>({ok:true,headers:new Headers(),body:{cancel:async()=>{cancelled++;}}})}),error=>error.code==='CLIP_DOWNLOAD_FAILED'&&error.details.networkCode==='EEXIST');
  assert.equal(await fs.readFile(file,'utf8'),'EXISTING');assert.equal(cancelled,1);
});
test('150MiB size limits remain enforced both in headers and the received stream',async t=>{
  for(const declared of [true,false]){
    const file=await target(t);let calls=0;
    await assert.rejects(download(url,file,{wait:async()=>assert.fail('must not retry'),fetchImpl:async()=>{
      calls++;return {ok:true,headers:new Headers(declared?{'content-length':String(151*1024*1024)}:{}),body:{cancel:async()=>{},async *[Symbol.asyncIterator](){yield {length:151*1024*1024};}}};
    }}),error=>error.code==='CLIP_TOO_LARGE');assert.equal(calls,1);await assert.rejects(fs.access(file));
  }
});
test('network failures retain clip identity and never become missing badge or successful approval',async t=>{
  const file=await target(t);
  const payload={kind:'record',streamerName:'검증',channelId:owner,seconds:36829,clipUrl:'https://chzzk.naver.com/clips/fixture123',hasClearBadge:true};
  const report=await verify(payload,{getChannelById:async()=>({channelName:'검증',followerCount:6794})},{
    resolveClip:async()=>({channelId:owner,url}),
    fetchVideo:async()=>download(url,file,{wait:noWait,fetchImpl:async()=>{throw new DOMException(url,'TimeoutError');}}),
    inspect:async()=>assert.fail('OCR must not run after failed download'),
  });
  assert.equal(report.approved,false);assert.equal(report.needsBadgeClip,false);assert.equal(report.errorCode,'CLIP_DOWNLOAD_TIMEOUT');assert.equal(report.errorDetails.clipId,'fixture123');assert.match(report.reasons.join(' '),/다운로드 시간이 초과/);assert.doesNotMatch(JSON.stringify(report),/never-show|https:|PARTIAL/);
  assert.equal(decide(payload,{...report,times:[{frame:'one',seconds:36829},{frame:'two',seconds:36829}],clearBadgeFrames:[{frame:'one'},{frame:'two'}]}).approved,false);
});
test('metadata and OCR timeouts have distinct user messages',()=>{
  const payload={kind:'record',channelId:owner,seconds:1};
  const report={channelId:owner,followers:3000,nameMatch:true,error:'safe'};
  assert.match(decide(payload,{...report,errorCode:'CLIP_METADATA_TIMEOUT'}).reasons.join(' '),/클립 정보 조회 시간이 초과/);
  assert.match(decide(payload,{...report,errorCode:'OCR_TIMEOUT'}).reasons.join(' '),/자동 판독 제한 시간/);
});
