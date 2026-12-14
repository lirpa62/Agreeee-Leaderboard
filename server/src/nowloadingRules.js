const { extractChannelId } = require('./chzzk');
const { validateUrl, CHZZK_HOSTS, YOUTUBE_HOSTS } = require('./validate');

function clipId(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && u.hostname === 'chzzk.naver.com' && !u.username && !u.password && !u.port ? /^\/clips\/([A-Za-z0-9_-]{5,80})\/?$/.exec(u.pathname)?.[1] || null : null; }
  catch { return null; }
}
function formatTime(ticks, precise=false) {
  const whole=Math.floor(ticks/100);
  return `${Math.floor(whole/3600)}:${String(Math.floor(whole%3600/60)).padStart(2,'0')}:${String(whole%60).padStart(2,'0')}${precise?'.'+String(ticks%100).padStart(2,'0'):''}`;
}
function timestamp(value) {
  const m=/^(\d{1,4}):([0-5]\d):([0-5]\d)(?:\.(\d{1,2}))?$/.exec(String(value || '').trim());
  return m?((Number(m[1])*3600+Number(m[2])*60+Number(m[3]))*100+Number((m[4] || '').padEnd(2,'0'))):null;
}
function vodLink(value) {
  try {const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(
    (u.hostname==='chzzk.naver.com'&&/^\/video\/\d+\/?$/.test(u.pathname)) ||
    (['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname)&&((u.pathname==='/watch'&&/^[\w-]{11}$/.test(u.searchParams.get('v') || ''))||/^\/(?:live|embed)\/[\w-]{11}\/?$/.test(u.pathname))) ||
    (u.hostname==='youtu.be'&&/^\/[\w-]{11}\/?$/.test(u.pathname)));
  }catch{return false;}
}
function validate(body,{baseRecord}={}) {
  if(body.kind==='ending') {
    const p=baseRecord?.payload;
    if(!p||baseRecord.status!=='approved'||p.kind!=='record'||!p.hasClearBadge||p.channelId!==extractChannelId(body.channelUrl)||Number(body.baseEntryId)!==baseRecord.id)return {ok:false,errors:['진엔딩 배지 추가는 같은 채널의 승인된 명예의 전당 기록이 필요합니다.']};
    if(body.hasTrueEndingBadge!==true)return {ok:false,errors:['진엔딩 배지 획득을 선택해 주세요.']};
    const checked=validate({...body,kind:'record',gameTime:{hours:Math.floor(p.seconds/3600),minutes:Math.floor(p.seconds%3600/60),seconds:p.seconds%60},clearDate:p.clearDate,color:p.color,hasClearBadge:true,hasTrueEndingBadge:true,isRetry:p.isRetry,isCasual:false});
    return checked.ok?{ok:true,value:{...checked.value,kind:'ending',baseEntryId:baseRecord.id,badgeOnly:true,isCasual:null}}:checked;
  }
  const errors = [];
  const kind = body.kind,speedrun=kind==='speedrun';
  if (!['record', 'shortcut','speedrun'].includes(kind)) errors.push('명예의 전당·풍선컵·스피드런 중 선택해 주세요.');
  const streamerName = String(body.streamerName || '').trim();
  if (!streamerName || streamerName.length > 50) errors.push('스트리머 이름은 1~50자로 입력해 주세요.');
  const channelId = extractChannelId(body.channelUrl);
  if (!channelId) errors.push('정확한 치지직 채널 주소를 선택해 주세요.');
  const time = body.gameTime || {};
  const parts = [time.hours, time.minutes, time.seconds].map(Number);
  if (parts.some(n => !Number.isInteger(n) || n < 0) || parts[0] > 999 || parts[1] >= 60 || parts[2] >= 60) errors.push('로딩 시간을 시간·분·초의 정수로 입력해 주세요.');
  const hundredths=speedrun?Number(time.hundredths ?? 0):0;
  if(!Number.isInteger(hundredths)||hundredths<0||hundredths>99)errors.push('소수점 둘째 자리는 0~99의 정수로 입력해 주세요.');
  const centiseconds=(parts[0]*3600+parts[1]*60+parts[2])*100+hundredths;
  const seconds=centiseconds/100;
  if (!Number.isFinite(seconds) || seconds <= 0) errors.push('로딩 시간은 0초보다 커야 합니다.');
  const clearDate = String(body.clearDate || '');
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clearDate) || Number.isNaN(Date.parse(clearDate)) || new Date(clearDate).toISOString().slice(0,10) !== clearDate || clearDate > today) errors.push('올바른 클리어 날짜를 입력해 주세요.');
  if (body.isCasual !== false) errors.push('캐주얼 모드 기록은 등록할 수 없습니다.');
  if (kind === 'record' && body.hasClearBadge !== true) errors.push('명예의 전당은 본편 클리어 배지가 필수입니다.');
  if (kind === 'shortcut' && body.isShortcut !== true) errors.push('풍선컵은 풍선 숏컷 사용 기록만 등록할 수 있습니다.');
  if (kind === 'shortcut' && (body.hasClearBadge === true || body.hasTrueEndingBadge === true || body.isRetry === true)) errors.push('본편 클리어·추가 엔딩·노풍선 재도전 항목은 명예의 전당에서만 선택할 수 있습니다.');
  const color = String(body.color || '').trim();
  if (color && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) errors.push('색상 코드를 확인해 주세요.');
  const clipUrl = String(body.clipUrl || '').trim();
  const badgeClipUrl = String(body.badgeClipUrl || '').trim();
  const vodUrl = String(body.vodUrl || '').trim();
  for (const url of [clipUrl, badgeClipUrl]) if (url && (url.length > 500 || !clipId(url))) errors.push('치지직 클립 주소를 확인해 주세요.');
  const vodError = validateUrl(vodUrl, '다시보기', [...CHZZK_HOSTS, ...YOUTUBE_HOSTS], '치지직 또는 유튜브 주소를 입력해 주세요.');
  if (vodError) errors.push(vodError);
  if (!clipUrl && !badgeClipUrl && !vodUrl) errors.push('클립 또는 다시보기 증빙이 필요합니다.');
  let vodStart='',vodEnd='';
  if(speedrun) {
    if(clipUrl||badgeClipUrl)errors.push('스피드런은 클립 대신 전체 다시보기를 제출해 주세요.');
    if(!vodLink(vodUrl))errors.push('스피드런은 치지직 또는 유튜브 다시보기 주소가 필요합니다.');
    const start=timestamp(body.vodStart),end=timestamp(body.vodEnd);
    if(start===null||end===null||end<=start)errors.push('다시보기 시작·종료 시간을 시:분:초 형식으로 입력하고 종료를 시작보다 늦게 지정해 주세요.');
    else {vodStart=formatTime(start,true);vodEnd=formatTime(end,true);}
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: {
    kind, streamerName, channelId, channelUrl: `https://chzzk.naver.com/${channelId}`,
    seconds, ...(speedrun?{centiseconds,vodStart,vodEnd}:{}), gameTime:formatTime(centiseconds,speedrun),
    clearDate, color: color || '#000080', clipUrl, badgeClipUrl, vodUrl,
    hasClearBadge: speedrun || body.hasClearBadge === true, hasTrueEndingBadge: !speedrun && body.hasTrueEndingBadge === true,
    isShortcut: kind === 'shortcut', isRetry: !speedrun && body.isRetry === true, isCasual: false,
  } };
}
function retryEligibility(payload, shortcutRecord) {
  if(payload.kind!=='record'||!payload.isRetry)return {ok:true};
  const p=shortcutRecord?.payload;
  if(shortcutRecord?.status!=='approved'||!Number.isSafeInteger(shortcutRecord?.id)||shortcutRecord.id<=0||p?.kind!=='shortcut'||p.channelId!==payload.channelId||!Number.isInteger(p.seconds)||p.seconds<=0)
    return {ok:false,error:'노풍선 재도전은 같은 채널의 승인된 풍선컵 기록이 있어야 등록할 수 있습니다.'};
  if(!Number.isInteger(payload.seconds)||payload.seconds<=0)return {ok:false,error:'올바른 로딩 시간을 입력해 주세요.'};
  const base={id:shortcutRecord.id,channelId:p.channelId,seconds:p.seconds,gameTime:p.gameTime};
  if(payload.seconds<=p.seconds)return {ok:true,base,manualOnly:true,reason:`제출한 로딩 시간이 풍선컵 기록 ${p.gameTime}과 같거나 짧아 관리자 수동 판정을 기다립니다.`};
  return {ok:true,base};
}
function decide(payload, report, {shortcutRecord}={}) {
  if(payload.kind==='speedrun')return {approved:false,needsBadgeClip:false,reasons:['스피드런은 자동 판독 없이 관리자가 전체 다시보기의 세이브 삭제·타이머·시작 및 종료 구간을 확인합니다.']};
  const retry=retryEligibility(payload,shortcutRecord);
  if(retry.manualOnly)return {approved:false,needsBadgeClip:false,reasons:[retry.reason]};
  if (report.manualOnly) return {approved:false,needsBadgeClip:false,reasons:['다시보기만 제출되어 OCR 없이 관리자 수동 승인을 기다립니다.']};
  const reasons = [];
  if (report.channelId !== payload.channelId) reasons.push('증빙 채널을 확인하지 못했거나 제출 채널과 다릅니다.');
  if (!Number.isFinite(report.followers) || report.followers < 3000) reasons.push('현재 팔로워 3,000명 이상 조건을 확인하지 못했습니다.');
  if (report.nameMatch !== true) reasons.push('입력한 이름과 실제 채널명이 일치하는지 관리자 확인이 필요합니다.');
  const casual=payload.kind!=='ending'&&Array.isArray(report.casualModeFrames)&&report.casualModeFrames.length>0;
  const incompleteModeCheck=payload.kind!=='ending'&&report.modeCheckIncomplete===true;
  if(casual)reasons.push('클립의 게임 제목줄에서 캐주얼 모드 표시를 확인해 자동 승인을 보류합니다. 명예의 전당·풍선컵은 클래식 모드 기록만 인정하므로 관리자 확인을 기다립니다.');
  else if(incompleteModeCheck)reasons.push('클립의 게임 모드 표시 확인을 완료하지 못해 자동 승인을 보류하고 관리자 확인을 기다립니다.');
  if (report.error) {
    const failures={
      OCR_TIMEOUT:'자동 판독 제한 시간을 초과해',
      CLIP_METADATA_TIMEOUT:'클립 정보 조회 시간이 초과되어',
      CLIP_METADATA_FAILED:'클립 정보를 가져오지 못해',
      CLIP_DOWNLOAD_TIMEOUT:'클립 다운로드 시간이 초과되어',
      CLIP_DOWNLOAD_FAILED:'클립을 내려받지 못해',
      CLIP_TOO_LARGE:'클립이 자동 판독 크기 한도(150MiB)를 초과해',
    };
    reasons.push(`${failures[report.errorCode] || '영상 자동 판독을 완료하지 못해'} 관리자 확인을 기다립니다. 같은 클립으로 다시 자동 판독할 수 있습니다.`);
    return {approved:false,needsBadgeClip:false,reasons};
  }
  if(casual||incompleteModeCheck)return {approved:false,needsBadgeClip:false,reasons};
  if(payload.kind==='ending'||payload.hasTrueEndingBadge){
    const frames=new Set((report.trueEndingBadgeFrames || []).filter(row=>row.allThree===true).map(row=>row.frame));
    if(frames.size<2)reasons.push('클립에서 ' +'로딩·본편·진엔딩 배지 3개를 함께 확인하지 못해 관리자 검토를 기다립니다. 배지 3개가 보이는 클립을 추가해 주세요.');
    if(payload.kind==='ending')return {approved:reasons.length===0,needsBadgeClip:frames.size<2,reasons};
  }
  const values = [...new Set((report.times || []).map(x => x.seconds))];
  const matched = (report.times || []).filter(x => x.seconds === payload.seconds);
  if (values.length !== 1 || new Set(matched.map(x=>x.frame)).size < 2) reasons.push('결과 화면의 로딩 시간을 여러 프레임에서 일치하게 확인하지 못했습니다.');
  const badgeFrames=payload.kind === 'shortcut' ? report.loadingBadgeFrames : report.clearBadgeFrames;
  const needsBadgeClip=new Set((badgeFrames || []).map(x=>x.frame)).size < 2;
  if (needsBadgeClip) reasons.push(payload.kind === 'shortcut'
    ? '클립에서 로딩 클리어 배지를 확인하지 못해 관리자 승인까지 보류됩니다. 배지가 보이는 클립을 추가해 주세요.'
    : '클립에서 본편 클리어 배지를 확인하지 못해 관리자 승인까지 보류됩니다. 클리어 배지가 보이는 클립을 추가해 주세요.');
  if(!retry.ok)reasons.push(retry.error);
  // Three visually matched badges replace the former unconditional manual-only rule.
  if(payload.hasTrueEndingBadge&&new Set((report.trueEndingBadgeFrames || []).filter(row=>row.allThree===true).map(row=>row.frame)).size<2)return {approved:false,needsBadgeClip:true,reasons};
  return { approved: reasons.length === 0, needsBadgeClip, reasons };
}
function publicRecords(entries, firsts={}) {
  // Count only approved personal-best improvements, in submission order.
  // Revoked entries never reach this publisher; clear dates do not define rank/history.
  const runHistory=new Map();
  for(const row of [...entries].sort((a,b)=>a.id-b.id)) {
    const p=row.payload;if(p.kind!=='speedrun')continue;
    const ticks=Number.isSafeInteger(p.centiseconds)?p.centiseconds:Math.round(p.seconds*100);
    if(!Number.isSafeInteger(ticks)||ticks<=0)continue;
    const history=runHistory.get(p.channelId)||[];
    if(!history.length||ticks<history.at(-1).centiseconds){
      history.push({id:row.id,centiseconds:ticks,gameTime:formatTime(ticks,true),clearDate:p.clearDate});
      runHistory.set(p.channelId,history);
    }
  }
  const endings=new Map();
  for(const row of entries)if(row.payload.kind==='ending'||(row.payload.kind==='record'&&row.payload.hasTrueEndingBadge))endings.set(row.payload.channelId,row.payload);
  const best = new Map();
  for (const row of entries) {
    if(row.payload.kind==='ending')continue;
    const p = row.payload, key = `${p.channelId}:${p.kind}`;
    if (!best.has(key) || best.get(key).seconds > p.seconds) best.set(key, {
      id: row.id, name: p.streamerName, channelId: p.channelId, channelUrl: p.channelUrl,
      kind: p.kind, seconds: p.seconds, ...(p.kind==='speedrun'?{centiseconds:p.centiseconds,vodStart:p.vodStart,vodEnd:p.vodEnd,...(p.speedrunTimingCorrection===true?{speedrunTimingCorrection:true}:{})}:{}), gameTime: p.gameTime, clearDate: p.clearDate,
      listedAt: row.first_published_at || null,
      color: p.color, hasClearBadge: p.hasClearBadge, hasTrueEndingBadge: p.hasTrueEndingBadge,
      channelImageUrl: profileUrl(row.report?.channelImageUrl),
      isRetry: p.isRetry, clipUrl: p.clipUrl, badgeClipUrl: p.badgeClipUrl, vodUrl: p.vodUrl,
      automatic: row.report?.automatic === true,
    });
  }
  const runs=new Map([...best.values()].filter(p=>p.kind==='speedrun').map(p=>[p.channelId,p]));
  return [...best.values()].map(p=>{const ending=p.kind==='record'?endings.get(p.channelId):null,hasEnding=p.hasTrueEndingBadge||Boolean(ending);return {...p,
    hasTrueEndingBadge:hasEnding,...(ending?{endingClipUrl:ending.clipUrl,endingBadgeClipUrl:ending.badgeClipUrl,endingVodUrl:ending.vodUrl}:{}),
    firstClear:p.kind!=='shortcut'&&p.hasClearBadge&&firsts.main?.channelId===p.channelId,
    firstEnding:p.kind!=='shortcut'&&hasEnding&&firsts.ending?.channelId===p.channelId,
    hasSpeedrun:runs.has(p.channelId),firstSpeedrun:runs.has(p.channelId)&&firsts.speedrun?.channelId===p.channelId,
    ...(runs.has(p.channelId)?{speedrunTime:runs.get(p.channelId).gameTime,speedrunUpdateCount:Math.max(0,(runHistory.get(p.channelId)?.length||1)-1)}:{}),
    ...(p.kind==='speedrun'&&(runHistory.get(p.channelId)?.length||0)>1?{speedrunPrevious:runHistory.get(p.channelId).at(-2)}:{}),
  };}).sort((a,b) => a.seconds - b.seconds || a.id - b.id);
}
function profileUrl(value) {
  try {const url=new URL(value);return url.protocol==='https:' && /(^|\.)pstatic\.net$/i.test(url.hostname) && !url.username && !url.password ? url.href : null;}
  catch{return null;}
}
module.exports = { validate, decide, retryEligibility, publicRecords, clipId, profileUrl, formatTime, timestamp, vodLink };
