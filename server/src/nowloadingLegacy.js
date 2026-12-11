const dataFile=require('./dataFile');
const {extractChannelId}=require('./chzzk');
const CATEGORIES=[['RECORD_DATA','명예의 전당'],['RETRY_DATA','노풍선 재도전'],['SHORTCUT_DATA','풍선컵'],['SPEEDRUN_DATA','스피드런']];
function createLegacyIndex({readData=()=>dataFile.readData(),now=Date.now}={}) {
  let cached=null,at=-Infinity;
  function index() {
    if(cached && now()-at<60000)return cached;
    const data=readData(),next=new Map();
    for(const [key,label] of CATEGORIES)for(const row of data[key] || []) {
      if(!row || typeof row!=='object')continue;
      const id=extractChannelId(row.channelUrl);if(!id)continue;
      const record={category:key,label,name:String(row.name || ''),gameTime:String(row.gameTime || ''),tosTime:row.tosTime?String(row.tosTime):null};
      const color=data.STREAMER_COLORS?.[row.name];if(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(color))record.color=color.length===4?'#'+color.slice(1).split('').map(c=>c+c).join(''):color;
      for(const field of ['channelUrl','clipUrl','vodUrl']) {
        try {const url=new URL(row[field]);if(url.protocol==='https:'&&!url.username&&!url.password)record[field]=url.href;}catch{}
      }
      if(!next.has(id))next.set(id,[]);next.get(id).push(record);
    }
    cached=next;at=now();return cached;
  }
  return {channels(){return [...index().keys()];},records(id){return index().get(id)||[];}};
}
module.exports={createLegacyIndex};
