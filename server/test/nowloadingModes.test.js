const test=require('node:test'),assert=require('node:assert/strict');
const {decide}=require('../src/nowloadingRules');
const {verify,inspectFile}=require('../src/nowloadingVerifier');
const {decodePreviews,selectPreviews,attachPreviews}=require('../src/nowloadingPreviews');
const channelId='a'.repeat(32);
const payload=extra=>({kind:'record',channelId,streamerName:'검증',seconds:3600,clipUrl:'https://chzzk.naver.com/clips/firstClip',hasTrueEndingBadge:false,...extra});
const observations=()=>({times:[{seconds:3600,text:'1:00:00',frame:'main-0001.png'},{seconds:3600,text:'1:00:00',frame:'main-0002.png'}],clearBadgeFrames:[{frame:'end-0001.png'},{frame:'end-0002.png'}],loadingBadgeFrames:[{frame:'end-0001.png'},{frame:'end-0002.png'}],trueEndingBadgeFrames:[{frame:'end-0001.png',allThree:true},{frame:'end-0002.png',allThree:true}]});
const marker={frame:'main-0001.png',text:'カジュアルモード',confidence:92,source:'title-bar',previewBox:[.1,.05,.3,.1]};
const metadata={channelId,followers:5000,nameMatch:true};
for(const kind of ['record','shortcut'])test(`${kind} cannot auto-approve a single confident casual marker even with all matching proof`,()=>{
 const p=payload({kind});const good={...metadata,...observations()};assert.equal(decide(p,good).approved,true);
 for(const text of ['カジュアルモード','캐주얼 모드']){
  const decision=decide(p,{...good,casualModeFrames:[{...marker,text}]});assert.equal(decision.approved,false);assert.equal(decision.needsBadgeClip,false);assert.match(decision.reasons.join(' '),/캐주얼 모드.*관리자/);assert.doesNotMatch(decision.reasons.join(' '),/배지.*추가/);
 }
});
test('only an ending-only update is exempt; a new record with an ending badge still requires classic mode',()=>{
 const report={...metadata,...observations(),casualModeFrames:[marker],modeCheckIncomplete:true};
 assert.equal(decide(payload({hasTrueEndingBadge:true}),report).approved,false);
 assert.equal(decide(payload({kind:'ending',hasTrueEndingBadge:true}),report).approved,true);
 assert.equal(decide(payload({kind:'ending',hasTrueEndingBadge:true}),{...report,trueEndingBadgeFrames:[]}).approved,false);
});
test('an unfinished mode check and missing evidence remain manual without asking for another badge clip',()=>{
 const result=decide(payload(),{...metadata,times:[],clearBadgeFrames:[],modeCheckIncomplete:true});assert.equal(result.approved,false);assert.equal(result.needsBadgeClip,false);assert.match(result.reasons[0],/모드 표시 확인을 완료하지 못해/);
 const failure=decide(payload(),{...metadata,...observations(),casualModeFrames:[marker],error:'safe timeout',errorCode:'OCR_TIMEOUT'});assert.equal(failure.approved,false);assert.match(failure.reasons.join(' '),/캐주얼/);assert.match(failure.reasons.join(' '),/제한 시간/);
});
const channel={getChannelById:async()=>({channelName:'검증',followerCount:5000})};
function dependencies(inspect,owners=[]){return {resolveClip:async id=>{owners.push(id);return {channelId,url:'https://media.invalid/'+id};},fetchVideo:async()=>{},inspect};}
test('a casual marker in a later submitted clip overrides earlier normal time and badge proof',async()=>{
 let call=0;const result=await verify(payload({badgeClipUrl:'https://chzzk.naver.com/clips/secondClip'}),channel,dependencies(async()=>++call===1?{...observations(),modeCheck:{status:'complete'},casualModeFrames:[]}:{...observations(),casualModeFrames:[marker],modeCheck:{status:'casual'}}));
 assert.equal(call,2);assert.equal(result.approved,false);assert.equal(result.automatic,false);assert.equal(result.casualModeFrames[0].frame,'secondClip:main-0001.png');assert.equal(result.needsBadgeClip,false);
});
test('an early casual marker skips later heavy OCR but still checks every submitted clip owner',async()=>{
 let calls=0;const owners=[];
 const result=await verify(payload({badgeClipUrl:'https://chzzk.naver.com/clips/secondClip'}),channel,dependencies(async()=>{calls++;return {...observations(),casualModeFrames:[marker],modeCheck:{status:'casual'}};},owners));
 assert.equal(calls,1);assert.deepEqual(owners,['firstClip','secondClip']);assert.equal(result.approved,false);
});
test('an incomplete mode check is propagated across clips and cannot silently approve',async()=>{
 let calls=0;const result=await verify(payload({badgeClipUrl:'https://chzzk.naver.com/clips/secondClip'}),channel,dependencies(async()=>({...observations(),casualModeFrames:[],modeCheck:{status:++calls===1?'incomplete':'complete'}})));
 assert.equal(result.approved,false);assert.equal(result.modeCheckIncomplete,true);assert.equal(result.modeChecks.length,2);
});
test('ending-only verification remains valid for casual recordings and still checks three badges',async()=>{
 const result=await verify(payload({kind:'ending',hasTrueEndingBadge:true}),channel,dependencies(async()=>({...observations(),casualModeFrames:[marker]})));
 assert.equal(result.approved,true);assert.equal(result.automatic,true);
});
test('malformed worker mode data fails instead of being interpreted as a clean classic clip',async()=>{
 for(const extra of [{casualModeFrames:{}},{modeCheck:{status:'unknown'}},{modeCheck:{status:'casual'},casualModeFrames:[]}]){
  await assert.rejects(inspectFile('/tmp/fixture.mp4',{execute:async()=>({stdout:JSON.stringify({...observations(),...extra})})}),error=>error.code==='OCR_INVALID_OUTPUT');
 }
});
test('mode crops have priority within four private previews and never enter serialized reports',async()=>{
 const jpeg=Buffer.from([255,216,255,217]);const image={kind:'mode',frame:'main-0001.png',recognized:true,data:jpeg.toString('base64')};
 const rows=decodePreviews([image]);assert.equal(rows.length,1);assert.equal(rows[0].kind,'mode');
 const selected=selectPreviews([...Array.from({length:4},()=>({...rows[0],kind:'time'})),...rows,...Array.from({length:4},()=>({...rows[0],kind:'badges'}))]);assert.equal(selected.length,4);assert.equal(selected[0].kind,'mode');
 const report=await verify(payload(),channel,dependencies(async()=>attachPreviews({...observations(),casualModeFrames:[marker],modeCheck:{status:'casual'}},rows)));
 assert.equal(report.reviewImages[0].kind,'mode');assert.equal(report.reviewImages[0].frame,'firstClip:main-0001.png');assert.equal(JSON.stringify(report).includes('reviewImages'),false);
});

test('unreadable mode candidates keep their evidence and cannot pass as classic mode',async()=>{
 const result=await verify(payload(),channel,dependencies(async()=>({...observations(),casualModeFrames:[],modeCandidateFrames:[{frame:'main-0001.png',previewBox:[.1,.1,.3,.2]}],modeCheck:{status:'incomplete'}})));
 assert.equal(result.approved,false);assert.equal(result.modeCheckIncomplete,true);assert.equal(result.modeCandidateFrames[0].frame,'firstClip:main-0001.png');assert.match(result.reasons.join(' '),/모드 표시 확인을 완료하지 못해/);
});
