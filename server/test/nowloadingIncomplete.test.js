const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const {verify,inspectFile}=require('../src/nowloadingVerifier');
test('an incomplete scan retains evidence but never approves even if the inspected frames agree',async()=>{
 const channelId='c'.repeat(32),payload={kind:'shortcut',streamerName:'검증',channelId,seconds:10,clipUrl:'https://chzzk.naver.com/clips/example123',isRetry:false,hasTrueEndingBadge:false};
 const seen={times:[{frame:'a',seconds:10},{frame:'b',seconds:10}],loadingBadgeFrames:[{frame:'a'},{frame:'b'}],clearBadgeFrames:[],casualModeFrames:[],modeCheck:{status:'complete',checkedFrames:2,labelReads:0}};
 const client={getChannelById:async()=>({channelName:'검증',followerCount:4000})};
 for(const incompleteScan of [true,false]){
  const report=await verify(payload,client,{resolveClip:async()=>({channelId,url:'fixture'}),fetchVideo:async(_,file)=>fs.writeFile(file,'fixture'),inspect:async()=>({...seen,incompleteScan})});
  assert.equal(report.times.length,2);assert.equal(report.loadingBadgeFrames.length,2);
  assert.equal(report.approved,!incompleteScan);assert.equal(report.automatic,!incompleteScan);
  if(incompleteScan){assert.equal(report.errorCode,'OCR_TIMEOUT');assert.equal(report.errorDetails.partialResult,true);assert.match(report.reasons.join(' '),/관리자 확인/);}
 }
});
test('an invalid partial-scan marker is rejected as worker output',async()=>{
 await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>({stdout:JSON.stringify({times:[],loadingBadgeFrames:[],clearBadgeFrames:[],incompleteScan:'false'})})}),e=>e.code==='OCR_INVALID_OUTPUT');
});
