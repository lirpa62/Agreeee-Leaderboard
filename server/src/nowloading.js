const express = require('express');
const { createStore, editVersion } = require('./nowloadingStore');
const { createPublisher } = require('./nowloadingPublish');
const { validate, clipId, decide, retryEligibility } = require('./nowloadingRules');
const { verify } = require('./nowloadingVerifier');
const limiter = require('./rateLimit');
const { createDeploymentProbe, liveStatus }=require('./nowloadingDeployment');
const { createLegacyIndex }=require('./nowloadingLegacy');

function createNowloading({ directory, repoDir, captcha, chzzk, adminOrigin, enabled = false,
  store = createStore(directory), publisher = createPublisher(store,repoDir,{profileLookup:id=>chzzk.getChannelById(id,{fresh:true})}), verifier = verify,
  deploymentProbe=createDeploymentProbe(), legacyIndex=createLegacyIndex(), notifySubmission=require('./notify').notifyNowloadingSubmission,
  notifyStatus=require('./notify').notifyNowloadingResult }) {
  const publicRouter = express.Router(), adminRouter = express.Router();
  let busy=false, stopped=false;
  function sendNotification(notifier,payload,meta) {
    const send=report=>{
      try{Promise.resolve(notifier(payload,{...meta,report})).catch(()=>{});}catch{}
    };
    if(meta.status!=='review'||Number.isSafeInteger(meta.report?.followers)||typeof chzzk.getChannelById!=='function'){send(meta.report);return;}
    // Notification-only lookup: never hold up intake, OCR or approval on Discord.
    Promise.resolve().then(()=>chzzk.getChannelById(payload.channelId,{fresh:true})).then(channel=>{
      if(store.get(meta.id)?.status!==meta.status)return;
      send({...meta.report,followers:channel?.followerCount ?? null,...(channel?{channelCheckedAt:new Date().toISOString()}:{})});
    }).catch(()=>{if(store.get(meta.id)?.status===meta.status)send(meta.report);});
  }
  function notifyOutcome(row,images=[]) {
    sendNotification(notifyStatus,row.payload,{id:row.id,status:row.status,message:row.note || '',report:row.report,images});
  }
  const safe = row => row && ({id:row.id,status:row.status,streamerName:row.payload.streamerName,
    kind:row.kind,baseEntryId:row.payload.baseEntryId || null,gameTime:row.payload.gameTime,clearDate:row.payload.clearDate,
    message:row.status==='review'&&row.report?.error&&!row.report?.errorCode&&!row.report?.adminEdited&&!row.report?.manualOnly
      ? '영상 자동 판독을 완료하지 못해 관리자 확인이 필요합니다. 같은 클립으로 다시 자동 판독할 수 있습니다.'
      : row.note || '',createdAt:row.created_at,publishedAt:row.published_at,
    automatic:row.report?.automatic === true,
    evidenceType:row.payload.clipUrl || row.payload.badgeClipUrl ? 'clip' : 'vod',
    requiresThreeBadges:row.payload.hasTrueEndingBadge===true,
    needsBadgeClip:row.status==='review' && !row.report?.error && row.report?.needsBadgeClip===true});
  async function flush() {
    if (!enabled) return;
    try { await publisher.flush(); }
    catch { console.error('[NowLoading] Git 발행 실패. 다음 주기에 재시도합니다.'); }
  }
  async function work() {
    if (busy || stopped || !enabled) return;
    const row=store.claim();
    if (!row) return;
    busy=true;
    try {
      const shortcutRecord=store.bestShortcut(row.payload.channelId,row.id),retry=retryEligibility(row.payload,shortcutRecord);
      const report=!retry.ok?{times:[],clearBadgeFrames:[],loadingBadgeFrames:[],approved:false,automatic:false,needsBadgeClip:false,reasons:[retry.error]}
        :retry.manualOnly?{times:[],clearBadgeFrames:[],loadingBadgeFrames:[],manualOnly:true,automatic:false,retryBase:retry.base,...decide(row.payload,{manualOnly:true},{shortcutRecord})}
        :row.kind==='speedrun'?{manualOnly:true,automatic:false,...decide(row.payload,{manualOnly:true})}:await verifier(row.payload,chzzk,{shortcutRecord});
      // A manual decision takes precedence over a later OCR result.
      if (store.get(row.id)?.status !== 'processing') return;
      // The cup record may be revoked or edited while OCR is running.
      const currentRetry=retryEligibility(row.payload,store.bestShortcut(row.payload.channelId,row.id));
      if(!currentRetry.ok){report.approved=false;report.automatic=false;report.needsBadgeClip=false;report.reasons=[...new Set([...(report.reasons||[]),currentRetry.error])];delete report.retryBase;}
      else if(currentRetry.base){
        report.retryBase=currentRetry.base;
        if(currentRetry.manualOnly){report.approved=false;report.automatic=false;report.manualOnly=true;report.needsBadgeClip=false;report.reasons=[currentRetry.reason];}
      }
      if(row.kind==='ending'&&report.approved&&!store.bestHall(row.payload.channelId)){
        report.approved=false;report.automatic=false;report.reasons=['승인된 본편 기록이 없어 진엔딩 배지 추가를 관리자에게 확인받아야 합니다.'];
      }
      const updated=store.change(row.id,report.approved ? 'approved' : 'review',report,
        report.approved ? (row.kind==='ending'?'배지 3개·채널·팔로워 검증을 통과했습니다. 기존 시간·날짜를 유지하고 진엔딩 배지를 추가합니다.':`시간·${row.kind==='shortcut'?'로딩 클리어':'본편 클리어'} 배지·채널·팔로워 자동 검증을 통과했습니다.`) : (report.reasons || []).join(' '),
        report.approved ? 'auto_approve' : 'manual_review');
      notifyOutcome(updated,report.reviewImages || []);
    } catch {
      if (store.get(row.id)?.status === 'processing') {
        const updated=store.change(row.id,'review',null,'자동 판독을 완료하지 못해 관리자 확인이 필요합니다.','manual_review');
        notifyOutcome(updated);
      }
    } finally {busy=false;}
  }
  publicRouter.get('/config',(_req,res)=>res.json({ok:true,enabled,automatic:enabled,siteKey:process.env.TURNSTILE_SITE_KEY || '',followerMinimum:3000}));
  publicRouter.get('/legacy',limiter({windowMs:60000,max:60}),(_req,res)=>{
    try{res.set('Cache-Control','public,max-age=60').json({ok:true,channels:legacyIndex.channels()});}
    catch{res.status(503).json({ok:false,error:'동의게임 기록을 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.'});}
  });
  publicRouter.get('/legacy/:channelId',limiter({windowMs:60000,max:60}),(req,res)=>{
    const id=req.params.channelId;
    if(!/^[a-f0-9]{32}$/i.test(id))return res.status(400).json({ok:false,error:'채널 ID를 확인해 주세요.'});
    try{res.set('Cache-Control','public,max-age=60').json({ok:true,records:legacyIndex.records(id.toLowerCase())});}
    catch{res.status(503).json({ok:false,error:'동의게임 기록을 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.'});}
  });
  publicRouter.get('/completion/:channelId',limiter({windowMs:60000,max:60}),(req,res)=>{
    const id=req.params.channelId.toLowerCase();
    if(!/^[a-f0-9]{32}$/.test(id))return res.status(400).json({ok:false,error:'채널 ID를 확인해 주세요.'});
    const row=store.bestHall(id),p=row?.payload;
    res.set('Cache-Control','no-store').json({ok:true,base:p?{id:row.id,channelId:p.channelId,gameTime:p.gameTime,clearDate:p.clearDate,hasTrueEndingBadge:store.hasTrueEnding(id)}:null});
  });
  publicRouter.get('/shortcut/:channelId',limiter({windowMs:60000,max:60}),(req,res)=>{
    const id=req.params.channelId.toLowerCase();
    if(!/^[a-f0-9]{32}$/.test(id))return res.status(400).json({ok:false,error:'채널 ID를 확인해 주세요.'});
    const row=store.bestShortcut(id),p=row?.payload;
    res.set('Cache-Control','no-store').json({ok:true,best:p?{id:row.id,channelId:p.channelId,seconds:p.seconds,gameTime:p.gameTime,clearDate:p.clearDate}:null});
  });
  publicRouter.get('/speedrun/:channelId',limiter({windowMs:60000,max:60}),(req,res)=>{
    const id=req.params.channelId.toLowerCase();
    if(!/^[a-f0-9]{32}$/.test(id))return res.status(400).json({ok:false,error:'채널 ID를 확인해 주세요.'});
    const row=store.bestSpeedrun(id),p=row?.payload;
    res.set('Cache-Control','no-store').json({ok:true,best:p?{id:row.id,centiseconds:p.centiseconds,gameTime:p.gameTime,clearDate:p.clearDate,vodUrl:p.vodUrl,vodStart:p.vodStart,vodEnd:p.vodEnd}:null});
  });
  publicRouter.post('/submissions',limiter({windowMs:600000,max:5}),async(req,res)=>{
    if (!enabled) return res.status(503).json({ok:false,errors:['기록 접수를 준비 중입니다.']});
    const baseRecord=req.body?.kind==='ending'?store.get(Number(req.body.baseEntryId)):undefined;
    const checked=validate(req.body || {},{baseRecord});
    if (!checked.ok) return res.status(400).json(checked);
    const result=await captcha.verify(req.body.captchaToken,req.ip);
    if (!result.ok) return res.status(403).json({ok:false,errors:[result.reason]});
    if(checked.value.kind==='ending'){
      const current=store.get(checked.value.baseEntryId);
      if(!current||current.status!=='approved')return res.status(409).json({ok:false,errors:['기존 본편 기록이 변경되었습니다. 다시 선택해 주세요.']});
      if(store.hasTrueEnding(checked.value.channelId))return res.status(409).json({ok:false,errors:['진엔딩 배지가 이미 등재되어 있습니다. 증빙 수정은 관리자에게 요청해 주세요.']});
    }
    if(checked.value.kind==='speedrun') {
      let channel;try{channel=await chzzk.getChannelById(checked.value.channelId,{fresh:true});}catch{}
      if(!Number.isFinite(channel?.followerCount))return res.status(503).json({ok:false,errors:['현재 팔로워 수를 확인하지 못했습니다. 잠시 후 다시 제출해 주세요.']});
      if(channel.followerCount<3000)return res.status(400).json({ok:false,errors:['스피드런은 현재 팔로워 3,000명 이상이어야 합니다.']});
      const previous=store.bestSpeedrun(checked.value.channelId);
      if(previous&&checked.value.centiseconds>=previous.payload.centiseconds)return res.status(409).json({ok:false,errors:[`이전 스피드런 ${previous.payload.gameTime}보다 짧은 기록만 등록할 수 있습니다.`]});
    }
    const shortcutRecord=store.bestShortcut(checked.value.channelId),retry=retryEligibility(checked.value,shortcutRecord);
    if(!retry.ok)return res.status(409).json({ok:false,errors:[retry.error]});
    const hasClip=Boolean(checked.value.clipUrl || checked.value.badgeClipUrl),needsOCR=hasClip&&!retry.manualOnly;
    if (needsOCR && store.list('queued').length >= 20) return res.status(429).set('Retry-After','120').json({ok:false,errors:['판독 대기 작업이 많습니다. 잠시 후 다시 제출해 주세요.']});
    const created=store.create(checked.value);
    if (created.duplicate) return res.status(409).json({ok:false,errors:['이 채널의 같은 리그 기록을 이미 검토 중입니다.'],id:created.duplicate});
    // 접수 성공 1건당 한 번만 알립니다. 알림 장애는 기록 접수를 막지 않습니다.
    sendNotification(notifySubmission,checked.value,{id:created.id,status:needsOCR?'queued':'review',...(!needsOCR?{report:{manualOnly:true}}:{}),...(retry.manualOnly?{message:retry.reason}:{})});
    if (!needsOCR) {
      const report={manualOnly:true,automatic:false,...(retry.base?{retryBase:retry.base}:{}),...decide(checked.value,{manualOnly:true},{shortcutRecord})};
      store.change(created.id,'review',report,report.reasons.join(' '),'manual_review');
      return res.status(202).json({ok:true,...created,status:'review',message:report.reasons.join(' ')});
    }
    res.status(202).json({ok:true,...created,status:'queued'});
    setImmediate(()=>{work().catch(()=>{});});
  });
  publicRouter.post('/submissions/:id/evidence',limiter({windowMs:600000,max:5}),async(req,res)=>{
    if (!enabled) return res.status(503).json({ok:false,errors:['기록 접수를 준비 중입니다.']});
    const id=Number(req.params.id);
    if (!Number.isSafeInteger(id) || id<=0 || !store.owns(id,req.body?.token)) return res.status(403).json({ok:false,errors:['이 기록을 제출한 브라우저에서만 증빙을 추가할 수 있습니다.']});
    const url=String(req.body?.badgeClipUrl || '').trim();
    if (url.length>500 || !clipId(url)) return res.status(400).json({ok:false,errors:['치지직 클립 주소를 확인해 주세요.']});
    const result=await captcha.verify(req.body?.captchaToken,req.ip);
    if (!result.ok) return res.status(403).json({ok:false,errors:[result.reason]});
    if (store.list('queued').length >= 20) return res.status(429).json({ok:false,errors:['판독 대기 작업이 많습니다. 잠시 후 다시 제출해 주세요.']});
    const row=store.addEvidence(id,url);
    if (!row) return res.status(409).json({ok:false,errors:['배지 증빙을 기다리는 기록에만 추가할 수 있습니다. 현재 상태를 다시 확인해 주세요.']});
    res.status(202).json({ok:true,id,status:'queued'});
    setImmediate(()=>{work().catch(()=>{});});
  });
  publicRouter.get('/submissions/:id',limiter({windowMs:60000,max:60}),async(req,res)=>{
    const id=Number(req.params.id);
    const row=Number.isSafeInteger(id) && id>0 ? store.get(id) : null;
    if (!row) return res.status(404).json({ok:false,error:'접수 번호를 찾을 수 없습니다.'});
    const entry=safe(row);
    if(row.status==='approved')entry.liveStatus=liveStatus(row,row.published_at?await deploymentProbe():null);
    res.set('Cache-Control','no-store').json({ok:true,entry});
  });
  publicRouter.get('/pending',limiter({windowMs:60000,max:60}),(_req,res)=>{
    res.set('Cache-Control','public,max-age=30').json({ok:true,rows:['queued','processing','review'].flatMap(status=>store.list(status)).slice(0,30).map(safe)});
  });
  adminRouter.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (!['GET','HEAD'].includes(req.method) && req.get('origin') !== adminOrigin) return res.status(403).json({ok:false,error:'관리자 페이지에서만 처리할 수 있습니다.'});
    next();
  });
  adminRouter.get('/entries',(_req,res)=>res.json({ok:true,rows:store.list().map(row=>({
    ...safe(row),payload:row.payload,report:row.report,version:editVersion(row),
  })),publication:store.publication(),firsts:store.firsts()}));
  adminRouter.post('/entries/:id/edit',(req,res)=>{
    const id=Number(req.params.id);
    const row=Number.isSafeInteger(id) && id>0 ? store.get(id) : null;
    if (!row) return res.status(404).json({ok:false,error:'기록을 찾을 수 없습니다.'});
    if (req.body?.confirmed!==true) return res.status(400).json({ok:false,error:'수정 내용을 확인해 주세요.'});
    // Channel identity is immutable. Only supported record fields can be changed.
    const fields=row.kind==='ending'?['clipUrl','badgeClipUrl','vodUrl']:['kind','gameTime','clearDate','color','clipUrl','badgeClipUrl','vodUrl','vodStart','vodEnd','speedrunTimingCorrection','hasClearBadge','hasTrueEndingBadge','isRetry'];
    const patch=Object.fromEntries(fields.filter(key=>Object.hasOwn(req.body?.changes || {},key)).map(key=>[key,req.body.changes[key]]));
    const p=row.payload;
    const ticks=p.centiseconds ?? Math.round(p.seconds*100),whole=Math.floor(ticks/100);
    const originalTime={hours:Math.floor(whole/3600),minutes:Math.floor(whole%3600/60),seconds:whole%60,hundredths:ticks%100};
    const candidate={...p,gameTime:originalTime,...patch};
    candidate.isShortcut=candidate.kind==='shortcut';
    const checked=validate(candidate,{baseRecord:row.kind==='ending'?store.get(p.baseEntryId):undefined});
    if (!checked.ok) return res.status(400).json({ok:false,error:checked.errors.join(' '),errors:checked.errors});
    if(Object.hasOwn(patch,'speedrunTimingCorrection')&&typeof patch.speedrunTimingCorrection!=='boolean')return res.status(400).json({ok:false,error:'측정 기준 보정 여부를 확인해 주세요.'});
    if(patch.speedrunTimingCorrection===true&&checked.value.kind!=='speedrun')return res.status(400).json({ok:false,error:'측정 기준 보정은 스피드런 기록에서만 설정할 수 있습니다.'});
    if(checked.value.kind==='speedrun'&&(Object.hasOwn(patch,'speedrunTimingCorrection')?patch.speedrunTimingCorrection:p.speedrunTimingCorrection)===true)checked.value.speedrunTimingCorrection=true;
    const retry=retryEligibility(checked.value,store.bestShortcut(checked.value.channelId,id));
    if(!retry.ok)return res.status(409).json({ok:false,error:retry.error});
    const result=store.edit(id,checked.value,req.body.version,String(req.body.note || '').trim().slice(0,500));
    if (result.error) return res.status(409).json({ok:false,error:result.error==='processing'
      ? '자동 판독 중에는 수정할 수 없습니다. 판독이 끝난 뒤 새로고침해 주세요.'
      : '다른 작업으로 기록이 변경되었습니다. 새로고침한 뒤 다시 수정해 주세요.'});
    if(row.status==='queued'&&result.row.status==='review')notifyOutcome(result.row);
    res.json({ok:true,entry:{...safe(result.row),payload:result.row.payload,report:result.row.report,version:editVersion(result.row)},publication:store.publication(),unchanged:result.unchanged});
  });
  adminRouter.post('/entries/:id/first/:kind',(req,res)=>{
    const row=store.get(Number(req.params.id));
    if(!row)return res.status(404).json({ok:false,error:'기록을 찾을 수 없습니다.'});
    if(req.body?.confirmed!==true)return res.status(400).json({ok:false,error:'최초 달성 증빙을 확인해 주세요.'});
    if(req.body.version!==editVersion(row))return res.status(409).json({ok:false,error:'기록이 변경되었습니다. 새로고침해 주세요.'});
    const result=store.setFirst(req.params.kind,row.id,{remove:req.body.remove===true,expected:req.body.expected ?? null,note:String(req.body.note || '').slice(0,500)});
    if(result.error)return res.status(409).json({ok:false,error:result.error==='conflict'?'최초 달성 지정이 변경되었습니다. 새로고침해 주세요.':'승인된 해당 배지 증빙이 있는 기록에만 최초 달성을 지정할 수 있습니다.'});
    res.json({ok:true,firsts:store.firsts(),publication:store.publication()});
  });
  adminRouter.post('/entries/:id/:action',async(req,res)=>{
    const id=Number(req.params.id);
    const row=Number.isSafeInteger(id) && id>0 ? store.get(id) : null;
    if (!row) return res.status(404).json({ok:false,error:'기록을 찾을 수 없습니다.'});
    const action=req.params.action;
    if (!['approve','reject','revoke','retry'].includes(action)) return res.sendStatus(404);
    if (req.body?.version && req.body.version!==editVersion(row)) return res.status(409).json({ok:false,error:'기록이 변경되었습니다. 새로고침한 뒤 다시 처리해 주세요.'});
    if (req.body?.confirmed !== true) return res.status(400).json({ok:false,error:'증빙 확인을 완료해 주세요.'});
    if (action === 'approve' && !['review','queued','processing'].includes(row.status)) return res.status(409).json({ok:false,error:'검토 대기·판독 대기·자동 판독 중인 기록만 승인할 수 있습니다.'});
    if (action === 'revoke' && row.status !== 'approved') return res.status(409).json({ok:false,error:'등재된 기록만 취소할 수 있습니다.'});
    if (action === 'retry' && row.status !== 'review') return res.status(409).json({ok:false,error:'관리자 검토 대기 기록만 재판독할 수 있습니다.'});
    if (action === 'reject' && !['review','queued','processing'].includes(row.status)) return res.status(409).json({ok:false,error:'검토 중인 기록만 반려할 수 있습니다.'});
    if(row.kind==='ending'&&action==='approve'&&!store.bestHall(row.payload.channelId))return res.status(409).json({ok:false,error:'승인된 본편 기록이 있어야 진엔딩 배지를 추가할 수 있습니다.'});
    if(row.kind==='speedrun') {
      if(action==='retry')return res.status(400).json({ok:false,error:'스피드런은 자동 판독하지 않습니다. 관리자가 다시보기를 확인해 주세요.'});
      const best=store.bestSpeedrun(row.payload.channelId,row.id);
      if(action==='approve'&&best&&row.payload.centiseconds>=best.payload.centiseconds)return res.status(409).json({ok:false,error:'이전 승인 스피드런보다 짧은 기록만 승인할 수 있습니다.'});
    }
    if(action==='approve') {
      const retry=retryEligibility(row.payload,store.bestShortcut(row.payload.channelId,row.id));
      if(!retry.ok)return res.status(409).json({ok:false,error:retry.error});
    }
    const status={approve:'approved',reject:'rejected',revoke:'rejected',retry:'queued'}[action];
    const note=String(req.body?.note || '').trim().slice(0,500);
    const report=action === 'approve' ? {...row.report,automatic:false} : row.report;
    const defaultNote=action==='approve'&&row.status!=='review'
      ? '자동 판독 완료를 기다리지 않고 관리자가 증빙을 확인하여 승인했습니다.'
      : action==='revoke'?'관리자 확인으로 등재가 취소되었습니다.':'관리자가 처리했습니다.';
    const updated=store.change(row.id,status,report,note || defaultNote,action);
    // Only committed data is public. Revocation also schedules a new Git publication.
    res.json({ok:true,entry:safe(updated)});
  });
  adminRouter.post('/publish',async(_req,res)=>{
    try {await publisher.flush();res.json({ok:true,publication:store.publication()});}
    catch {res.status(502).json({ok:false,error:'Git 발행에 실패했습니다. 서버 연결을 확인한 뒤 다시 시도해 주세요.'});}
  });
  const workerTimer=setInterval(()=>{work().catch(()=>{});},2000);workerTimer.unref();
  const publishTimer=setInterval(()=>{flush().catch(()=>{});},30000);publishTimer.unref();
  if (enabled) setImmediate(()=>{work().catch(()=>{});flush().catch(()=>{});});
  return {publicRouter,adminRouter,work,flush,store,close(){stopped=true;clearInterval(workerTimer);clearInterval(publishTimer);store.close();}};
}
module.exports = { createNowloading };
