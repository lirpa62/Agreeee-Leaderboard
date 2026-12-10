const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { publicRecords } = require('./nowloadingRules');

function createPublisher(store, repoDir, { push = true } = {}) {
  let running = null;
  const git = async (...args) => (await execFile('git', args, {cwd:repoDir,timeout:30000,maxBuffer:1024*1024,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}})).stdout.trim();
  async function flush() {
    const state = store.publication();
    if (state.revision === state.published) return;
    const snapshot = publicRecords(store.approved());
    const output = path.join(repoDir, 'data.js');
    await fs.writeFile(output + '.tmp', `// Generated from reviewed NowLoading submissions.\nglobalThis.NOWLOADING_RECORDS = ${JSON.stringify(snapshot,null,2)};\n`, {mode:0o644});
    await fs.rename(output + '.tmp', output);
    const dirty = await git('status','--porcelain','--','data.js');
    if (dirty) {
      await git('add','--','data.js');
      await git('commit','-m',`Update NowLoading records (revision ${state.revision})`);
    }
    // Retry a previous push even when the commit already succeeded.
    if (push) {
      await git('fetch','origin','main');
      try { await git('rebase','origin/main'); }
      catch (error) { await git('rebase','--abort').catch(()=>{}); throw error; }
      await git('push','origin','HEAD:main');
    }
    store.published(state.revision);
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
