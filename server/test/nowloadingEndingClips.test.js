const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const {verify,inspectFile}=require('../src/nowloadingVerifier');
const channelId='a'.repeat(32),primary='mainclip123',badge='badgeclip123';
const payload=(extra={})=>({kind:'ending',streamerName:'검증',channelId,seconds:7227,hasTrueEndingBadge:true,clipUrl:`https://chzzk.naver.com/clips/${primary}`,badgeClipUrl:`https://chzzk.naver.com/clips/${badge}`,...extra});
const result=(extra={})=>({times:[],clearBadgeFrames:[],loadingBadgeFrames:[],trueEndingBadgeFrames:[],...extra});
const proven=()=>result({trueEndingBadgeFrames:[{frame:'one',allThree:true},{frame:'two',allThree:true}]});
async function timeout(){return inspectFile('/tmp/mock.mp4',{execute:async()=>{throw Object.assign(new Error('internal command'),{killed:true,signal:'SIGTERM',stdout:''});}});}
async function run(p,{owners={},outputs={},resolveError}={}){
 const calls={owners:[],downloads:[],inspections:[],files:[]};
 const report=await verify(p,{getChannelById:async()=>({channelName:'검증',followerCount:3000})},{
  resolveClip:async id=>{calls.owners.push(id);if(id===resolveError)throw Error('metadata unavailable');return {channelId:owners[id] || channelId,url:`https://media.invalid/${id}`};},
  fetchVideo:async(url,file)=>{if(p.kind==='ending')assert.equal(calls.owners.length,new Set([p.clipUrl,p.badgeClipUrl].filter(Boolean)).size);const id=new URL(url).pathname.slice(1);calls.downloads.push(id);calls.files.push(file);await fs.writeFile(file,id);},
  inspect:async(file,options)=>{const id=await fs.readFile(file,'utf8');calls.inspections.push(id);assert.equal(options.kind,p.kind);const value=outputs[id];return typeof value==='function'?value():value || result();}
 });
 for(const file of calls.files)await assert.rejects(fs.access(file));return {report,calls};
}
test('ending checks every owner before inspecting badge clip first and stops after proof',async()=>{
 const {report,calls}=await run(payload(),{outputs:{[badge]:proven(),[primary]:()=>{throw Error('unneeded primary must not be inspected');}}});
 assert.deepEqual(calls.owners,[badge,primary]);assert.deepEqual(calls.inspections,[badge]);assert.equal(report.approved,true);assert.equal(report.automatic,true);assert.equal(report.times.length,0);assert.ok(report.trueEndingBadgeFrames.every(r=>r.frame.startsWith(badge+':')));
});
test('ending continues after badge clip timeout and approves independently confirmed primary',async()=>{
 const {report,calls}=await run(payload(),{outputs:{[badge]:timeout,[primary]:proven()}});assert.deepEqual(calls.inspections,[badge,primary]);assert.equal(report.approved,true);assert.equal(report.error,undefined);assert.deepEqual(report.clipErrors,[{clipId:badge,code:'OCR_TIMEOUT'}]);
});
test('ending tries both clips and retains safe timeout when neither proves three badges',async()=>{
 const {report,calls}=await run(payload(),{outputs:{[badge]:timeout,[primary]:result()}});assert.deepEqual(calls.inspections,[badge,primary]);assert.equal(report.approved,false);assert.equal(report.errorCode,'OCR_TIMEOUT');assert.equal(report.errorDetails.clipId,badge);assert.equal(report.needsBadgeClip,false);assert.doesNotMatch(JSON.stringify(report),/internal command|\/tmp\//);
});
test('ending rejects unrelated or unresolved primary even with a valid badge clip',async()=>{
 for(const options of [{owners:{[primary]:'other'}},{resolveError:primary}]){
  const {report,calls}=await run(payload(),{...options,outputs:{[badge]:proven()}});assert.equal(report.approved,false);assert.ok(report.error);assert.deepEqual(calls.downloads,[]);assert.deepEqual(calls.inspections,[]);
 }
});
test('ending deduplicates repeated URLs and still requires two separate matching frames',async()=>{
 const {report,calls}=await run(payload({clipUrl:`https://chzzk.naver.com/clips/${badge}`}),{outputs:{[badge]:result({trueEndingBadgeFrames:[{frame:'same',allThree:true},{frame:'same',allThree:true}]})}});assert.deepEqual(calls.inspections,[badge]);assert.equal(report.approved,false);assert.equal(report.needsBadgeClip,true);
});
test('ordinary time records keep main-first order and inspect every clip for conflicting times',async()=>{
 const normal=result({times:[{frame:'one',seconds:7227},{frame:'two',seconds:7227}],clearBadgeFrames:[{frame:'one'},{frame:'two'}]});
 const {report,calls}=await run(payload({kind:'record',hasTrueEndingBadge:false}),{outputs:{[primary]:normal,[badge]:result({times:[{frame:'other',seconds:7228}]})}});assert.deepEqual(calls.inspections,[primary,badge]);assert.equal(report.approved,false);assert.match(report.reasons.join(' '),/로딩 시간/);
});
test('ordinary time records still stop and fail on a worker timeout',async()=>{
 const {report,calls}=await run(payload({kind:'record',hasTrueEndingBadge:false}),{outputs:{[primary]:timeout,[badge]:proven()}});assert.deepEqual(calls.inspections,[primary]);assert.equal(report.approved,false);assert.equal(report.errorCode,'OCR_TIMEOUT');
});
