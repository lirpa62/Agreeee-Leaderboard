const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { publicRecords, profileUrl } = require('./nowloadingRules');

function createPublisher(store, repoDir, { push = true, profileLookup, now = () => new Date().toISOString() } = {}) {
  let running = null;
  const profiles=new Map();
  const git = async (...args) => (await execFile('git', args, {cwd:repoDir,timeout:30000,maxBuffer:1024*1024,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}})).stdout.trim();
  async function flush() {
    const state = store.publication();
    const manifestPath=path.join(repoDir,'records.json');
    if (state.revision === state.published) {
      let valid=false;
      try {const manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));valid=manifest.version===1 && manifest.recordSchema===4 && manifest.revision===state.revision;}catch{}
      // A migration commit whose first push failed must also be retried.
      if(valid && (!push || await git('rev-list','--count','origin/main..HEAD')==='0'))return;
    }
    const firstPublicationAt=now();
    const approved=store.approved();
    const snapshot = publicRecords(approved,store.firsts()).map(record=>({...record,listedAt:record.listedAt || firstPublicationAt}));
    if(profileLookup)for(const record of snapshot) {
      if(record.channelImageUrl)continue;
      const saved=profiles.get(record.channelId);
      if(saved && Date.now()-saved.at<86400000){record.channelImageUrl=saved.url;continue;}
      try {
        const channel=await profileLookup(record.channelId);
        record.channelImageUrl=profileUrl(channel?.channelImageUrl);
        if(record.channelImageUrl)profiles.set(record.channelId,{url:record.channelImageUrl,at:Date.now()});
      }catch{/* A missing profile does not prevent record publication. */}
    }
    const output = path.join(repoDir, 'data.js');
    await fs.writeFile(output + '.tmp', `// Generated from reviewed NowLoading submissions.\nglobalThis.NOWLOADING_RECORDS = ${JSON.stringify(snapshot,null,2)};\n`, {mode:0o644});
    await fs.rename(output + '.tmp', output);
    const badgeUpdateIds=approved.filter(row=>row.kind==='ending'&&snapshot.some(record=>record.kind==='record'&&record.channelId===row.payload.channelId&&record.hasTrueEndingBadge)).map(row=>row.id);
    await fs.writeFile(manifestPath+'.tmp',JSON.stringify({version:1,recordSchema:4,revision:state.revision,recordIds:snapshot.map(record=>record.id),badgeUpdateIds},null,2)+'\n',{mode:0o644});
    await fs.rename(manifestPath+'.tmp',manifestPath);
    const dirty = await git('status','--porcelain','--','data.js','records.json');
    if (dirty) {
      await git('add','--','data.js','records.json');
      await git('commit','-m',`Update NowLoading records (revision ${state.revision})`);
    }
    // Retry a previous push even when the commit already succeeded.
    if (push) {
      await git('fetch','origin','main');
      try { await git('rebase','origin/main'); }
      catch (error) { await git('rebase','--abort').catch(()=>{}); throw error; }
      await git('push','origin','HEAD:main');
    }
    store.published(state.revision,snapshot.map(({id,listedAt})=>({id,listedAt})));
  }
  return {
    flush() {
      if (running) return running;
      running = flush().catch(error => { store.publishError('Git 발행을 완료하지 못했습니다. 다시 발행해 주세요.'); throw error; }).finally(()=>{running=null;});
      return running;
    },
  };
}
module.exports = { createPublisher };
