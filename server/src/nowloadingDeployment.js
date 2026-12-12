const PUBLIC_MANIFEST='https://nowloading-leaderboard.pages.dev/records.json';

function createDeploymentProbe({fetchImpl=globalThis.fetch,ttl=10000,now=Date.now}={}) {
  let cached=null,checkedAt=-Infinity,running=null;
  return async function probe() {
    if(now()-checkedAt<ttl)return cached;
    if(running)return running;
    running=(async()=>{
      try {
        const response=await fetchImpl(PUBLIC_MANIFEST,{redirect:'error',signal:AbortSignal.timeout(4000),headers:{'Cache-Control':'no-cache'}});
        if(!response.ok)throw new Error('Manifest unavailable');
        const text=await response.text();
        if(text.length>1024*1024)throw new Error('Manifest too large');
        const value=JSON.parse(text);
        if(value.version!==1 || !Number.isSafeInteger(value.revision) || value.revision<0 || !Array.isArray(value.recordIds) || !value.recordIds.every(id=>Number.isSafeInteger(id)&&id>0))throw new Error('Invalid manifest');
        if(value.badgeUpdateIds!==undefined&&(!Array.isArray(value.badgeUpdateIds)||!value.badgeUpdateIds.every(id=>Number.isSafeInteger(id)&&id>0)))throw new Error('Invalid badge acknowledgements');
        cached=value;
      }catch{/* Preserve the last verified deployment; never infer success from a push. */}
      finally{checkedAt=now();}
      return cached;
    })().finally(()=>{running=null;});
    return running;
  };
}
function liveStatus(row,manifest) {
  if(!row.published_at || !manifest || manifest.revision<row.revision)return 'waiting';
  if(row.kind==='ending')return (manifest.badgeUpdateIds || []).includes(row.id)?'listed':'unlinked';
  return manifest.recordIds.includes(row.id)?'listed':'superseded';
}
module.exports={createDeploymentProbe,liveStatus};
