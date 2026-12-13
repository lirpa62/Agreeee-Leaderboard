/**
 * Discord 웹훅 알림
 *
 * ⚠ 원칙: 알림 실패가 제출·승인 처리를 막아서는 안 됩니다.
 *   모든 호출은 예외를 삼키고, 절대 await 로 요청 흐름을 막지 않습니다.
 *
 * DISCORD_WEBHOOK_URL 이 없으면 조용히 비활성화됩니다.
 */

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";
const ADMIN_URL = process.env.ADMIN_PUBLIC_URL || "";
const TIMEOUT_MS = 6000;

// Discord 레이트리밋(초당 ~5회)에 걸리지 않도록 최소 간격을 둡니다.
const MIN_INTERVAL_MS = 1200;
let lastSentAt = 0;
let queue = Promise.resolve();

const COLORS = {
  info: 0x3a93ff, // Luna 블루
  success: 0x3d8b37,
  warning: 0xe0a900,
  danger: 0xc1272d,
};

function isEnabled() {
  return Boolean(WEBHOOK_URL);
}

async function post(payload, files=[]) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const url=new URL(WEBHOOK_URL);
    if(payload.components?.length){url.searchParams.set('with_components','true');url.searchParams.set('wait','true');}
    let body,headers;
    if(files.length){
      body=new FormData();body.set('payload_json',JSON.stringify(payload));
      files.forEach((file,index)=>body.set(`files[${index}]`,new Blob([file.data],{type:'image/jpeg'}),file.name));
    }else{body=JSON.stringify(payload);headers={'Content-Type':'application/json'};}
    let res = await fetch(url.href, {method:'POST',headers,body,signal:controller.signal});
    // A rejected image upload must not hide the review request itself.
    if(files.length && [400,413].includes(res.status)){
      try{await res.body?.cancel();}catch{}
      const fallback={...payload,embeds:payload.embeds.slice(0,1)};delete fallback.attachments;
      fallback.embeds=[{...fallback.embeds[0],footer:{text:'판독 이미지 전송에 실패했습니다. 원본 클립을 확인해 주세요.'}}];
      res=await fetch(url.href,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fallback),signal:controller.signal});
    }
    if (!res.ok && res.status !== 204) {
      console.warn(`[알림] Discord 응답 ${res.status}`);
    }
  } catch (e) {
    // 네트워크 오류 등 — 로그만 남기고 넘어갑니다.
    console.warn(`[알림] 전송 실패: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 순차 전송 + 최소 간격 유지 (호출자를 막지 않음) */
let queuedImageBytes=0;
function send(payload, images=[]) {
  if (!isEnabled()) return;
  let files=images;
  const bytes=files.reduce((sum,file)=>sum+file.data.length,0);
  if(queuedImageBytes+bytes>8*1024*1024){
    files=[];payload={...payload,embeds:payload.embeds.slice(0,1)};delete payload.attachments;
    payload.embeds=[{...payload.embeds[0],footer:{text:'알림이 많아 이미지 첨부를 생략했습니다. 원본 클립을 확인해 주세요.'}}];
  }
  const reserved=files.length?bytes:0;queuedImageBytes+=reserved;
  queue = queue.then(async () => {
    const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastSentAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastSentAt = Date.now();
    try{await post(payload,files);}finally{queuedImageBytes-=reserved;}
  });
}

function leagueOf(sub) {
  if (sub.kind === "speedrun") return "⚡ 스피드런";
  if (sub.is_shortcut || sub.isShortcut) return "🎈 풍선 숏컷";
  if (sub.is_retry || sub.isRetry) return "📜 재도전 인정";
  if (sub.is_casual || sub.isCasual) return "⚠️ 캐주얼 모드";
  return "🏆 명예의 전당";
}

/** Discord 임베드 필드 값은 비어 있으면 안 됩니다. */
function safe(value, fallback = "—") {
  const s = String(value ?? "").trim();
  return s.length ? s.slice(0, 1024) : fallback;
}

function nowloadingPayload(sub,{id,title,color,state,message,report,review=false}) {
  const fields=[
    {name:'스트리머',value:safe(sub.streamerName),inline:true},
    {name:'리그',value:sub.kind==='ending'?'진엔딩 배지 추가':sub.kind==='speedrun'?'스피드런':sub.kind==='shortcut'?'풍선컵':'명예의 전당',inline:true},
    {name:sub.kind==='ending'?'기존 로딩 기록 (유지)':sub.kind==='speedrun'?'클리어 시간':'로딩에 쓴 시간',value:safe(sub.gameTime),inline:true},
    {name:'클리어 날짜',value:safe(sub.clearDate),inline:true},
    {name:'처리 상태',value:state,inline:true},
    {name:'채널',value:safe(sub.channelUrl)},
  ];
  if(sub.kind==='speedrun')fields.push({name:'다시보기 구간',value:`${sub.vodStart} → ${sub.vodEnd}`});
  if(message)fields.push({name:'판독·검토 안내',value:safe(message)});
  for(const [key,label] of [['clipUrl','클립'],['badgeClipUrl','배지 추가 클립'],['vodUrl','다시보기']])if(sub[key])fields.push({name:label,value:safe(sub[key])});
  if(report){
    const count=report.followers;
    fields.push({name:'팔로워',value:Number.isSafeInteger(count)&&count>=0?`${count.toLocaleString('ko-KR')}명 · ${count>=3000?'기준 충족':'기준 미달'}`:'조회하지 못함',inline:true});
    const checked=Date.parse(report.channelCheckedAt);
    fields.push({name:'팔로워 조회 시각',value:Number.isFinite(checked)?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'medium',hour12:false}).format(new Date(checked))+' (한국시간)':'확인 시각 없음',inline:true});
    if(Array.isArray(report.casualModeFrames)&&report.casualModeFrames.length)fields.push({name:'게임 모드 표시',value:'캐주얼 모드 표시 감지 · 클래식 모드 증빙을 관리자에게 확인받아야 합니다.'});
    if(report.modeCheckIncomplete===true)fields.push({name:'게임 모드 표시',value:'모드 표시를 명확히 판독하지 못해 관리자 확인이 필요합니다.'});
    if(!report.manualOnly){
      const times=Array.isArray(report.times)?report.times:[];
      const values=[...new Set(times.map(row=>row.text).filter(text=>/^\d{1,3}:\d{2}:\d{2}$/.test(text)))];
      fields.push({name:'OCR 인식 시간',value:sub.kind==='ending'?'배지 추가 요청 · 시간 재검사 생략':safe(values.slice(0,10).map(text=>`${text} (${new Set(times.filter(row=>row.text===text).map(row=>row.frame)).size}개 프레임)`).join('\n'),'확인하지 못함')});
      const frames=key=>new Set((Array.isArray(report[key])?report[key]:[]).map(row=>row.frame)).size;
      fields.push({name:'배지 판독',value:`로딩 ${frames('loadingBadgeFrames')}개 · 본편 ${frames('clearBadgeFrames')}개 · 진엔딩 3개 동시 확인 ${frames('trueEndingBadgeFrames')}개 프레임`});
    }
  }
  let url;try{
    const target=new URL('/admin/nowloading.html',ADMIN_URL);
    if(!['https:','http:'].includes(target.protocol)||target.username||target.password)throw Error();
    if(Number.isSafeInteger(Number(id))&&Number(id)>0)target.searchParams.set('entry',String(Number(id)));
    url=target.href;
  }catch{}
  return {allowed_mentions:{parse:[]},embeds:[{title:`${title} #${id}`,color,...(url?{url}:{}),fields,
    ...(review?{footer:{text:'판독 이미지는 검토 참고용입니다. 원본 증빙 확인 후 관리자 페이지에서 승인하세요.'}}:{}),timestamp:new Date().toISOString()}],
    ...(url?{components:[{type:1,components:[{type:2,style:5,label:'관리자 페이지에서 검토',url}]}]}:{})};
}

/** Submissions that bypass OCR are announced once as manual review at intake. */
function notifyNowloadingSubmission(sub, {id,status,message,report}={}) {
  const review=status==='review';
  send(nowloadingPayload(sub,{id,
    title:review?'🔎 NowLoading 관리자 승인 필요':'NowLoading 기록 등록 요청',
    color:review?COLORS.warning:COLORS.info,
    state:review?'관리자 수동 승인 대기':'클립 자동 판독 대기',report,review,
    message:review?(message || (sub.kind==='ending'?'기존 본편 기록에 진엔딩 배지만 추가하는 수동 검토입니다.':sub.kind==='speedrun'?'스피드런은 세이브 삭제·타이머·시작/종료 구간을 관리자에게 확인받습니다.':'다시보기만 제출되어 관리자 수동 확인을 기다립니다.')):null,
  }));
}

/** One outcome notification for each committed OCR result/manual-review transition. */
function notifyNowloadingResult(sub,{id,status,message,report,images=[]}={}) {
  if(!['approved','review'].includes(status))return;
  const approved=status==='approved';
  const payload=nowloadingPayload(sub,{id,
    title:approved?'✅ NowLoading 자동 승인':'🔎 NowLoading 관리자 승인 필요',
    color:approved?COLORS.success:COLORS.warning,
    state:approved?'자동 승인 · 리더보드 반영 대기':'관리자 수동 승인 대기',report,review:!approved,
    message:message || (approved?'자동 검증을 통과했습니다. 리더보드 반영을 기다립니다.':'관리자가 증빙을 확인해야 합니다.'),
  });
  const files=[];
  if(!approved)for(const image of images.slice(0,4)){
    if(!['time','badges','mode'].includes(image.kind)||!Buffer.isBuffer(image.data)||image.data.length>160*1024||! /^(?:[A-Za-z0-9]+:)?(?:main|end|refine)-\d{4}\.png$/.test(image.frame))continue;
    const name=`review-${files.length+1}.jpg`;
    const label=image.kind==='mode'?'게임 모드 표시':image.kind==='time'?'로딩 시간':'클리어 배지';
    files.push({name,data:image.data});
    payload.embeds.push({title:`${label} ${image.recognized?'판독 화면':'판독 후보 (미확인)'}`,description:image.frame,image:{url:`attachment://${name}`}});
  }
  if(files.length)payload.attachments=files.map((file,index)=>({id:index,filename:file.name,description:payload.embeds[index+1].title}));
  else if(!approved)payload.embeds[0].footer={text:report?.manualOnly?'자동 판독 없이 수동 검토하는 요청입니다. 관리자 페이지에서 원본 증빙을 확인해 주세요.':'첨부할 판독 이미지가 없습니다. 관리자 페이지에서 원본 클립을 확인해 주세요.'};
  send(payload,files);
}

function notifyNewSubmission(sub, verify = {}) {
  if (!isEnabled()) return;

  const verdictLabel =
    { pass: "✅ 기준 충족", fail: "❌ 기준 미달", review: "⚠️ 확인 필요" }[
      verify.verdict
    ] || "⚠️ 확인 필요";

  const fields = [
    { name: "리그", value: safe(leagueOf(sub)), inline: true },
    { name: "클리어 회차", value: safe(sub.gameTime), inline: true },
  ];
  if (sub.tosTime) {
    fields.push({ name: "이용약관", value: safe(sub.tosTime), inline: true });
  }
  fields.push({
    name: "채널 확인",
    value: safe(
      verify.channelName
        ? `${verify.channelName} · 팔로워 ${
            verify.followerCount != null
              ? verify.followerCount.toLocaleString() + "명"
              : "조회 실패"
          }`
        : "채널을 확정하지 못했습니다",
    ),
    inline: false,
  });
  fields.push({ name: "자동 판정", value: verdictLabel, inline: true });

  const evidence = [
    sub.clipUrl ? `[클립](${sub.clipUrl})` : null,
    sub.vodUrl ? `[다시보기](${sub.vodUrl})` : null,
  ].filter(Boolean);
  fields.push({
    name: "증빙",
    value: evidence.length ? evidence.join(" · ") : "없음",
    inline: true,
  });

  send({
    username: "리더보드 인정협회",
    embeds: [
      {
        title: `📝 새 기록 등록 요청 #${sub.id}`,
        description: `**${safe(sub.streamerName)}**`,
        color:
          verify.verdict === "pass"
            ? COLORS.success
            : verify.verdict === "fail"
              ? COLORS.danger
              : COLORS.warning,
        fields,
        footer: ADMIN_URL
          ? { text: `검토하기 → ${ADMIN_URL}` }
          : { text: "관리자 화면에서 검토해 주세요" },
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

/** 승인 / 반려 / 승인취소 처리 알림 */
function notifyReviewed(sub, action, extra = {}) {
  if (!isEnabled()) return;

  const meta = {
    // 승인은 data.js 수정까지이고, 리더보드 반영은 '발행' 이후입니다.
    approved: { title: "✅ 승인 — 발행 대기", color: COLORS.success },
    rejected: { title: "🚫 반려", color: COLORS.danger },
    reverted: { title: "↩️ 승인 취소 — 기록 삭제", color: COLORS.danger },
    reopened: { title: "🔄 대기로 되돌림 — 재검토", color: COLORS.warning },
    // 관리자가 아니라 제출자 본인이 취소한 경우입니다.
    cancelled: { title: "🗑 제출자가 취소함", color: COLORS.info },
  }[action] || { title: action, color: COLORS.info };

  const fields = [
    { name: "리그", value: safe(leagueOf(sub)), inline: true },
    { name: "기록", value: safe(sub.game_time || sub.gameTime), inline: true },
  ];

  if (extra.reason) {
    fields.push({
      name: "사유",
      value: extra.reason === "casual" ? "캐주얼 모드 확인" : "오등록 정정",
      inline: true,
    });
  }
  // 발행은 배포 크레딧을 아끼려고 모아서 하므로,
  // 잊지 않도록 쌓인 미발행 건수를 함께 알립니다.
  if (typeof extra.unpublished === "number" && extra.unpublished > 0) {
    fields.push({
      name: "미발행",
      value: `${extra.unpublished}건 — 관리자 화면에서 '발행'을 눌러야 리더보드에 반영됩니다.`,
      inline: false,
    });
  }
  // 재도전 승인으로 기존 숏컷 기록의 이름이 함께 바뀐 경우
  if (extra.balloon?.updated) {
    fields.push({
      name: "숏컷 기록 표시",
      value: safe(`🎈 추가 — ${extra.balloon.previous} → ${extra.balloon.name}`),
      inline: false,
    });
  }
  if (extra.note) {
    fields.push({ name: "메모", value: safe(extra.note), inline: false });
  }

  send({
    username: "리더보드 인정협회",
    embeds: [
      {
        title: `${meta.title} #${sub.id}`,
        description: `**${safe(sub.streamer_name || sub.streamerName)}**`,
        color: meta.color,
        fields,
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

/**
 * 거부(캡차·검증 실패)가 짧은 시간에 몰릴 때 경고.
 * 도배를 막기 위해 창(window)당 한 번만 보냅니다.
 */
const ABUSE_WINDOW_MS = 10 * 60 * 1000;
const ABUSE_THRESHOLD = 12;
let abuseCount = 0;
let abuseWindowStart = Date.now();
let abuseAlertedAt = 0;

function recordRejection(kind) {
  if (!isEnabled()) return;

  const now = Date.now();
  if (now - abuseWindowStart > ABUSE_WINDOW_MS) {
    abuseWindowStart = now;
    abuseCount = 0;
  }
  abuseCount++;

  // 임계치를 넘고, 같은 창에서 아직 안 알렸다면 한 번만 발송
  if (abuseCount === ABUSE_THRESHOLD && now - abuseAlertedAt > ABUSE_WINDOW_MS) {
    abuseAlertedAt = now;
    send({
      username: "리더보드 인정협회",
      embeds: [
        {
          title: "🚨 비정상 제출 시도 감지",
          description:
            `최근 10분 동안 거부된 요청이 ${abuseCount}건을 넘었습니다.\n` +
            `마지막 사유: ${safe(kind)}\n\n` +
            `어뷰징 시도일 수 있으니 서버 로그를 확인해 주세요.`,
          color: COLORS.danger,
          timestamp: new Date().toISOString(),
        },
      ],
    });
  }
}

/** 발행 완료 알림 */
function notifyPublished(result, items) {
  if (!isEnabled()) return;

  // 승인취소와 '대기로 되돌리기' 모두 data.js 에서 제거된 건입니다.
  const isRemoval = (i) => i.revert_reason || i.reopened_from_published;
  const added = items.filter((i) => !isRemoval(i));
  const removed = items.filter(isRemoval);

  const list = items
    .slice(0, 15)
    .map(
      (s) =>
        `${isRemoval(s) ? "➖" : "➕"} ${s.streamer_name} (${s.game_time})`,
    )
    .join("\n");

  send({
    username: "리더보드 인정협회",
    embeds: [
      {
        title: `🚀 발행 완료 — ${items.length}건`,
        description:
          list + (items.length > 15 ? `\n… 외 ${items.length - 15}건` : ""),
        color: COLORS.success,
        fields: [
          { name: "추가", value: `${added.length}건`, inline: true },
          { name: "삭제", value: `${removed.length}건`, inline: true },
          {
            name: "Git",
            value: safe(
              `커밋 ${result.sha}${result.pushed ? " · 푸시됨" : " · 푸시 안 함(수동 필요)"}`,
            ),
            inline: false,
          },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

module.exports = {
  isEnabled,
  notifyNewSubmission,
  notifyNowloadingSubmission,
  notifyNowloadingResult,
  notifyReviewed,
  notifyPublished,
  recordRejection,
};
