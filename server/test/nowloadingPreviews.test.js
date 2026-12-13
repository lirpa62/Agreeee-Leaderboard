const test=require('node:test'),assert=require('node:assert/strict');
const {decodePreviews,selectPreviews,attachPreviews}=require('../src/nowloadingPreviews');
const {inspectFile,verify}=require('../src/nowloadingVerifier');
const jpeg=Buffer.from([255,216,255,217]);
const row={kind:'time',frame:'main-0001.png',recognized:true,data:jpeg.toString('base64')};
const output={times:[{frame:'main-0001.png',text:'1:00:00',seconds:3600}],clearBadgeFrames:[],loadingBadgeFrames:[]};
test('preview bytes stay out of serialized reports and reject paths, non-images and oversized data',()=>{
 const images=decodePreviews([row,{...row,frame:'../../secret.png'},{...row,data:Buffer.from('not an image').toString('base64')},{...row,data:'a'.repeat(300000)}]);
 assert.equal(images.length,1);assert.deepEqual(images[0].data,jpeg);
 const report=attachPreviews({...output},images);assert.equal(report.reviewImages.length,1);assert.deepEqual(JSON.parse(JSON.stringify(report)),output);assert.equal(Object.hasOwn({...report},'reviewImages'),false);
});
test('combined previews remain bounded with room for both time and badge clips',()=>{
 const rows=Array.from({length:8},(_,i)=>({...row,kind:i<4?'time':'badges'}));
 const images=selectPreviews(rows);assert.equal(images.length,4);assert.equal(images.filter(row=>row.kind==='badges').length,2);
});
test('worker previews are decoded separately without changing the OCR observations',async()=>{
 let args;
 const report=await inspectFile('/tmp/fixture.mp4',{execute:async(...received)=>{args=received[1];return {stdout:JSON.stringify({...output,previews:[row]})};}});
 assert.ok(args.includes('--previews'));assert.deepEqual(JSON.parse(JSON.stringify(report)),output);assert.equal(report.reviewImages.length,1);
});
test('verifier retains private crops after temporary cleanup and timestamps the follower snapshot',async()=>{
 const channelId='a'.repeat(32),p={kind:'record',streamerName:'검증',channelId,seconds:3600,hasTrueEndingBadge:false,clipUrl:'https://chzzk.naver.com/clips/fixtureClip'};
 const report=await verify(p,{getChannelById:async()=>({channelName:'검증',followerCount:3456})},{resolveClip:async()=>({channelId,url:'https://media.invalid/video'}),fetchVideo:async()=>{},inspect:async()=>attachPreviews({...output},decodePreviews([row]))});
 assert.equal(report.approved,false);assert.equal(report.followers,3456);assert.ok(Number.isFinite(Date.parse(report.channelCheckedAt)));assert.equal(report.reviewImages[0].frame,'fixtureClip:main-0001.png');assert.deepEqual(report.reviewImages[0].data,jpeg);assert.equal(JSON.stringify(report).includes('reviewImages'),false);
});
