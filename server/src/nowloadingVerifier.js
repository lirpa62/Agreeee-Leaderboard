const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { clipId, decide } = require('./nowloadingRules');
const { compareNames } = require('./validate');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function json(url) {
  const headers={'User-Agent':UA,'Accept':'application/json'};
  if (new URL(url).hostname === 'creatorhub-api.naver.com') Object.assign(headers,{'Origin':'https://m.naver.com','Referer':'https://m.naver.com/'});
  const response = await fetch(url, { headers, signal:AbortSignal.timeout(15000), redirect:'error' });
  if (!response.ok) throw new Error('공개 영상 정보를 조회하지 못했습니다.');
  const text = await response.text();
  if (text.length > 5*1024*1024) throw new Error('영상 정보가 너무 큽니다.');
  return JSON.parse(text);
}
async function mediaInfo(id) {
  const meta = (await json(`https://api.chzzk.naver.com/service/v1/clips/${id}/detail?optionalProperties=OWNER_CHANNEL`)).content;
  if (!meta?.videoId || !meta.optionalProperty?.ownerChannel?.channelId || !meta.duration || meta.duration > 180) throw new Error('자동 판독 가능한 3분 이내 공개 클립이 아닙니다.');
  const query = new URLSearchParams({ userInteraction:'true',seedType:'PERSONAL',serviceType:'CHZZK',seedMediaId:meta.videoId,mediaType:'SHORT_FORM',panelType:'sdk_chzzk',referer:`https://chzzk.naver.com/clips/${id}`,recType:'CHZZK',recId:JSON.stringify({seedClipUID:id,fromType:'GLOBAL',listType:'RECOMMEND'}),enableReverse:'false',adAllowed:'true',clickNsc:'chzzk_url_clip',clickArea:'clip_item',deviceType:'html5_mo',profileOverride:'false' });
  const content = (await json(`https://creatorhub-api.naver.com/api/v9.0/clipviewer/card?${query}`)).body?.card?.content;
  if (content?.mediaId !== meta.videoId) throw new Error('영상 식별자가 일치하지 않습니다.');
  const sets = content.vod?.playback?.MPD?.[0]?.Period?.[0]?.AdaptationSet || [];
  const candidates = sets.flatMap(set => set.Representation || []).filter(r => /^PD_/.test(r['@id']) && Number(r['@height']) >= 720).sort((a,b)=> Number(a['@height'])-Number(b['@height']));
  const url = new URL(candidates[0]?.BaseURL?.[0]);
  if (url.protocol !== 'https:' || !/(^|\.)pstatic\.net$/.test(url.hostname) || !url.pathname.endsWith('.mp4') || url.username || url.password || url.port) throw new Error('허용된 영상 원본을 찾지 못했습니다.');
  return {url:url.href, channelId:meta.optionalProperty.ownerChannel.channelId, duration:meta.duration};
}
async function download(url, target) {
  const response = await fetch(url, {headers:{'User-Agent':UA},signal:AbortSignal.timeout(60000),redirect:'error'});
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 150*1024*1024) throw new Error('영상 크기 또는 다운로드 상태를 확인해 주세요.');
  const output = await fs.open(target,'wx',0o600);
  let size=0;
  try { for await(const chunk of response.body) {size+=chunk.length;if(size>150*1024*1024) throw new Error('자동 판독 영상 크기 한도를 초과했습니다.'); await output.write(chunk);} }
  finally {await output.close();}
}
class InspectionError extends Error {
  constructor(code, details={}) {
    super(code==='OCR_TIMEOUT'?'영상 자동 판독 제한 시간을 초과했습니다.':'영상 분석 도구 실행을 완료하지 못했습니다.');
    this.code=code;this.details=details;
  }
}
function workerOutput(stdout) {try{return JSON.parse(stdout);}catch{return null;}}
async function inspectFile(file,{execute=execFile,kind='record',trueEnding=false}={}) {
  let stdout;
  try {
    ({stdout}=await execute('nice',['-n','10','python3',path.join(__dirname,'nowloading_ocr.py'),'--kind',['shortcut','ending'].includes(kind)?kind:'record',...(trueEnding?['--true-ending']:[]),file], {timeout:240000,maxBuffer:2*1024*1024,env:{...process.env,OMP_THREAD_LIMIT:'1',OPENBLAS_NUM_THREADS:'1',TMPDIR:path.dirname(file)}}));
  }catch(error){
    const output=workerOutput(error.stdout),workerError=/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(output?.error || '')?output.error:null;
    const timeout=error.code==='ETIMEDOUT'||(error.killed===true&&error.signal==='SIGTERM')||workerError==='TimeoutExpired';
    throw new InspectionError(timeout?'OCR_TIMEOUT':'OCR_PROCESS_FAILED',{workerError,signal:error.signal || null});
  }
  const result=workerOutput(stdout);
  if(result?.error)throw new InspectionError(result.error==='TimeoutExpired'?'OCR_TIMEOUT':'OCR_PROCESS_FAILED');
  if(!result||!Array.isArray(result.times)||!Array.isArray(result.clearBadgeFrames)||!Array.isArray(result.loadingBadgeFrames))throw new InspectionError('OCR_INVALID_OUTPUT');
  return result;
}
function endingProven(report) {
  return new Set(report.trueEndingBadgeFrames.filter(row=>row.allThree===true).map(row=>row.frame)).size>=2;
}
async function verify(payload, chzzk, {resolveClip=mediaInfo,fetchVideo=download,inspect=inspectFile}={}) {
  const report = {times:[],clearBadgeFrames:[],loadingBadgeFrames:[],trueEndingBadgeFrames:[],channelId:null,followers:null};
  const endingOnly=payload.kind==='ending';
  const clips = [...new Set((endingOnly?[payload.badgeClipUrl,payload.clipUrl]:[payload.clipUrl,payload.badgeClipUrl]).filter(Boolean))];
  if (!clips.length) return {...report,manualOnly:true,automatic:false,...decide(payload,{manualOnly:true})};
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'nowloading-evidence-'));
  try {
    const channel = await chzzk.getChannelById(payload.channelId, {fresh:true});
    report.followers = channel?.followerCount ?? null;
    report.channelImageUrl = channel?.channelImageUrl || null;
    report.nameMatch = compareNames(payload.streamerName,channel?.channelName).match === 'same';
    const sourceFor=async id=>{
      const source=await resolveClip(id);
      if(source.channelId!==payload.channelId)throw new Error('증빙이 제출한 스트리머의 채널과 다릅니다.');
      report.channelId=source.channelId;
      return source;
    };
    // Verify every submitted clip's owner before an ending-only early return.
    // Otherwise a valid badge clip could hide an unrelated main clip.
    const sources=[];
    if(endingOnly)for(const clip of clips)sources.push(await sourceFor(clipId(clip)));
    const failures=[];
    for (let index=0;index<clips.length;index++) {
      const id = clipId(clips[index]);
      const source = endingOnly?sources[index]:await sourceFor(id);
      const file = path.join(temporary,`${index}.mp4`);
      try {
        await fetchVideo(source.url,file);
        const result = await inspect(file,{kind:payload.kind,trueEnding:payload.hasTrueEndingBadge===true});
        if (result.error) throw new Error('영상 OCR을 완료하지 못했습니다.');
        report.times.push(...result.times.map(x=>({...x,frame:`${id}:${x.frame}`})));
        report.clearBadgeFrames.push(...result.clearBadgeFrames.map(x=>({...x,frame:`${id}:${x.frame}`})));
        report.loadingBadgeFrames.push(...(result.loadingBadgeFrames || []).map(x=>({...x,frame:`${id}:${x.frame}`})));
        report.trueEndingBadgeFrames.push(...(result.trueEndingBadgeFrames || []).map(x=>({...x,frame:`${id}:${x.frame}`})));
      }catch(error){
        if(!endingOnly)throw error;
        failures.push(error);
        (report.clipErrors ||= []).push({clipId:id,code:error instanceof InspectionError?error.code:'EVIDENCE_UNAVAILABLE'});
      }finally{await fs.rm(file,{force:true});}
      // Ending updates need badges only. A timeout in another owned clip does
      // not invalidate independently verified three-badge evidence.
      if(endingOnly&&endingProven(report))break;
    }
    if(endingOnly&&!endingProven(report)&&failures.length)throw failures[0];
  } catch(error) {
    report.error=error.message;
    if(error instanceof InspectionError){report.errorCode=error.code;report.errorDetails=error.details;}
  }
  finally {await fs.rm(temporary,{recursive:true,force:true});}
  const decision = decide(payload,report);
  return {...report,...decision,automatic:decision.approved};
}
module.exports = { verify, inspectFile, mediaInfo };
