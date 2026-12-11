const { extractChannelId } = require('./chzzk');
const { validateUrl, CHZZK_HOSTS, YOUTUBE_HOSTS } = require('./validate');

function clipId(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && u.hostname === 'chzzk.naver.com' && !u.username && !u.password && !u.port ? /^\/clips\/([A-Za-z0-9_-]{5,80})\/?$/.exec(u.pathname)?.[1] || null : null; }
  catch { return null; }
}
function validate(body) {
  const errors = [];
  const kind = body.kind;
  if (!['record', 'shortcut'].includes(kind)) errors.push('명예의 전당 또는 풍선컵을 선택해 주세요.');
  const streamerName = String(body.streamerName || '').trim();
  if (!streamerName || streamerName.length > 50) errors.push('스트리머 이름은 1~50자로 입력해 주세요.');
  const channelId = extractChannelId(body.channelUrl);
  if (!channelId) errors.push('정확한 치지직 채널 주소를 선택해 주세요.');
  const time = body.gameTime || {};
  const parts = [time.hours, time.minutes, time.seconds].map(Number);
  if (parts.some(n => !Number.isInteger(n) || n < 0) || parts[0] > 999 || parts[1] >= 60 || parts[2] >= 60) errors.push('로딩 시간을 시간·분·초의 정수로 입력해 주세요.');
  const seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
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
  return errors.length ? { ok: false, errors } : { ok: true, value: {
    kind, streamerName, channelId, channelUrl: `https://chzzk.naver.com/${channelId}`,
    seconds, gameTime: `${parts[0]}:${String(parts[1]).padStart(2,'0')}:${String(parts[2]).padStart(2,'0')}`,
    clearDate, color: color || '#000080', clipUrl, badgeClipUrl, vodUrl,
    hasClearBadge: body.hasClearBadge === true, hasTrueEndingBadge: body.hasTrueEndingBadge === true,
    isShortcut: kind === 'shortcut', isRetry: body.isRetry === true, isCasual: false,
  } };
}
function decide(payload, report) {
  if (report.manualOnly) return {approved:false,needsBadgeClip:false,reasons:['다시보기만 제출되어 OCR 없이 관리자 수동 승인을 기다립니다.']};
  const reasons = [];
  if (report.channelId !== payload.channelId) reasons.push('증빙 채널을 확인하지 못했거나 제출 채널과 다릅니다.');
  if (!Number.isFinite(report.followers) || report.followers < 3000) reasons.push('현재 팔로워 3,000명 이상 조건을 확인하지 못했습니다.');
  if (report.nameMatch !== true) reasons.push('입력한 이름과 실제 채널명이 일치하는지 관리자 확인이 필요합니다.');
  if (report.error) {
    reasons.push(report.errorCode==='OCR_TIMEOUT'
      ? '자동 판독 제한 시간을 초과해 관리자 확인을 기다립니다. 같은 클립으로 다시 자동 판독할 수 있습니다.'
      : '영상 자동 판독을 완료하지 못해 관리자 확인을 기다립니다. 같은 클립으로 다시 자동 판독할 수 있습니다.');
    return {approved:false,needsBadgeClip:false,reasons};
  }
  const values = [...new Set((report.times || []).map(x => x.seconds))];
  const matched = (report.times || []).filter(x => x.seconds === payload.seconds);
  if (values.length !== 1 || new Set(matched.map(x=>x.frame)).size < 2) reasons.push('결과 화면의 로딩 시간을 여러 프레임에서 일치하게 확인하지 못했습니다.');
  const badgeFrames=payload.kind === 'shortcut' ? report.loadingBadgeFrames : report.clearBadgeFrames;
  const needsBadgeClip=new Set((badgeFrames || []).map(x=>x.frame)).size < 2;
  if (needsBadgeClip) reasons.push(payload.kind === 'shortcut'
    ? '클립에서 로딩 클리어 배지를 확인하지 못해 관리자 승인까지 보류됩니다. 배지가 보이는 클립을 추가해 주세요.'
    : '클립에서 본편 클리어 배지를 확인하지 못해 관리자 승인까지 보류됩니다. 클리어 배지가 보이는 클립을 추가해 주세요.');
  if (payload.isRetry) reasons.push('숏컷 이후 노풍선 재도전 여부는 관리자 확인이 필요합니다.');
  if (payload.hasTrueEndingBadge) reasons.push('추가 엔딩 배지는 관리자 확인이 필요합니다.');
  return { approved: reasons.length === 0, needsBadgeClip, reasons };
}
function publicRecords(entries) {
  const best = new Map();
  for (const row of entries) {
    const p = row.payload, key = `${p.channelId}:${p.kind}`;
    if (!best.has(key) || best.get(key).seconds > p.seconds) best.set(key, {
      id: row.id, name: p.streamerName, channelId: p.channelId, channelUrl: p.channelUrl,
      kind: p.kind, seconds: p.seconds, gameTime: p.gameTime, clearDate: p.clearDate,
      listedAt: row.first_published_at || null,
      color: p.color, hasClearBadge: p.hasClearBadge, hasTrueEndingBadge: p.hasTrueEndingBadge,
      channelImageUrl: profileUrl(row.report?.channelImageUrl),
      isRetry: p.isRetry, clipUrl: p.clipUrl, badgeClipUrl: p.badgeClipUrl, vodUrl: p.vodUrl,
      automatic: row.report?.automatic === true,
    });
  }
  return [...best.values()].sort((a,b) => a.seconds - b.seconds || a.id - b.id);
}
function profileUrl(value) {
  try {const url=new URL(value);return url.protocol==='https:' && /(^|\.)pstatic\.net$/i.test(url.hostname) && !url.username && !url.password ? url.href : null;}
  catch{return null;}
}
module.exports = { validate, decide, publicRecords, clipId, profileUrl };
