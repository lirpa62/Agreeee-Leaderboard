const dataFile=require('./dataFile');
const {extractChannelId}=require('./chzzk');
const {parseTime,formatParts}=require('./time');
const CATEGORIES=[['RECORD_DATA','명예의 전당'],['RETRY_DATA','노풍선 재도전'],['SHORTCUT_DATA','풍선컵'],['SPEEDRUN_DATA','스피드런']];
const cleanName=name=>String(name||'').replace('*','');
function publicRecord(entry,data) {
  const row=entry.row;
  const record={category:entry.category,label:entry.label,name:String(row.name||''),gameTime:String(row.gameTime||''),tosTime:row.tosTime?String(row.tosTime):null};
  const color=data.STREAMER_COLORS?.[row.name];
  if(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(color))record.color=color.length===4?'#'+color.slice(1).split('').map(c=>c+c).join(''):color;
  for(const field of ['channelUrl','clipUrl','vodUrl']) {
    try {const url=new URL(row[field]);if(url.protocol==='https:'&&!url.username&&!url.password)record[field]=url.href;}catch{}
  }
  return record;
}
function totalTime(minutes) {
  const seconds=Math.floor(minutes*60+.0001);
  return formatParts({hours:Math.floor(seconds/3600),minutes:Math.floor(seconds%3600/60),seconds:seconds%60});
}
function createLegacyIndex({readData=()=>dataFile.readData(),now=Date.now}={}) {
  let cached=null,at=-Infinity;
  function index() {
    if(cached&&now()-at<60000)return cached;
    const data=readData(),next=new Map(),entries=new Map();
    for(const [category,label] of CATEGORIES)entries.set(category,(data[category]||[]).filter(row=>row&&typeof row==='object').map(row=>({row,category,label})));
    const hall=[...entries.get('RECORD_DATA'),...entries.get('RETRY_DATA')];
    const score=(entry,metric)=>parseTime(entry.row.gameTime)+(metric==='total'?parseTime(entry.row.tosTime):0);
    function standings(source,league,metric) {
      // 전작과 같은 안정 정렬·연속 순위입니다. 채널 주소가 없는 공개 기록도 인원에 포함합니다.
      const ordered=source.filter(entry=>/\d+(?:\.\d+)?(?:시간|분|초)/.test(String(entry.row.gameTime))).sort((a,b)=>score(a,metric)-score(b,metric));
      const snapshots=ordered.map((entry,i)=>{
        const record=publicRecord(entry,data);
        return {name:metric==='game'&&entry.category==='SPEEDRUN_DATA'?cleanName(record.name):record.name,rank:i+1,time:metric==='game'?record.gameTime:totalTime(score(entry,metric)),...(record.channelUrl?{channelUrl:record.channelUrl}:{}),...(record.clipUrl?{clipUrl:record.clipUrl}:{}),...(record.color?{color:record.color}:{})};
      });
      return new Map(ordered.map((entry,i)=>[entry,{league,metric,rank:i+1,total:ordered.length,current:snapshots[i],previous:snapshots[i-1]||null,next:snapshots[i+1]||null}]));
    }
    const hallRanks=standings(hall,'명예의 전당','total');
    const retryRanks=standings([...entries.get('RETRY_DATA')],'노풍선 재도전','total');
    const cupRanks=standings([...entries.get('SHORTCUT_DATA')],'풍선컵','total');
    // 전작 스피드런 목록은 명예의 전당·재도전을 병합한 뒤 명시적 스피드런 최고 기록으로 덮어씁니다.
    const speedrun=new Map(hall.map(entry=>[cleanName(entry.row.name),entry])),attempts=new Map();
    for(const entry of entries.get('SPEEDRUN_DATA')) {
      const name=cleanName(entry.row.name),old=attempts.get(name);
      if(!old||score(entry,'game')<score(old,'game'))attempts.set(name,entry);
    }
    for(const [name,entry] of attempts)speedrun.set(name,entry);
    const speedRanks=standings([...speedrun.values()],'스피드런','game');
    for(const [category,rows] of entries)for(const entry of rows) {
      const id=extractChannelId(entry.row.channelUrl);if(!id)continue;
      const record=publicRecord(entry,data);
      let ranking=category==='RECORD_DATA'?hallRanks.get(entry):category==='RETRY_DATA'?retryRanks.get(entry):category==='SHORTCUT_DATA'?cupRanks.get(entry):null;
      if(category==='SPEEDRUN_DATA') {
        const current=speedrun.get(cleanName(entry.row.name));
        if(current&&extractChannelId(current.row.channelUrl)===id) {
          ranking=speedRanks.get(current);
          if(ranking)ranking={...ranking,currentRecord:current===entry};
        }
      }
      if(ranking)record.ranking=ranking;
      if(!next.has(id))next.set(id,[]);next.get(id).push(record);
    }
    cached=next;at=now();return cached;
  }
  return {channels(){return [...index().keys()];},records(id){return index().get(id)||[];}};
}
module.exports={createLegacyIndex};
