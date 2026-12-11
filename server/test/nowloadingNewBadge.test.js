const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const Database=require('better-sqlite3');
const {execFileSync}=require('node:child_process');
const {createStore,editVersion}=require('../src/nowloadingStore');
const {createPublisher}=require('../src/nowloadingPublish');
const {validate}=require('../src/nowloadingRules');
function payload(extra={}){
  const checked=validate({kind:'record',streamerName:'새 기록',channelUrl:'https://chzzk.naver.com/0123456789abcdef0123456789abcdef',gameTime:{hours:2,minutes:0,seconds:0},clearDate:'2026-01-01',hasClearBadge:true,isCasual:false,clipUrl:'https://chzzk.naver.com/clips/fixtureClip',...extra});
  assert.equal(checked.ok,true);return checked.value;
}
function directory(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nowloading-new-badge-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function repo(dir){
  const target=path.join(dir,'repo');fs.mkdirSync(target);
  const git=(...args)=>execFileSync('git',args,{cwd:target,stdio:'pipe'}).toString().trim();
  git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.writeFileSync(path.join(target,'data.js'),'globalThis.NOWLOADING_RECORDS=[];\n');git('add','.');git('commit','-m','initial');
  const records=()=>{const context={};vm.runInNewContext(fs.readFileSync(path.join(target,'data.js'),'utf8'),context);return context.NOWLOADING_RECORDS;};
  return {target,git,records};
}
test('legacy migration preserves payloads and backfills the earliest approval rather than a recent edit',t=>{
  const dir=directory(t),db=new Database(path.join(dir,'nowloading.db'));
  db.exec(`CREATE TABLE entries(id INTEGER PRIMARY KEY AUTOINCREMENT,status TEXT NOT NULL,payload TEXT NOT NULL,channel_id TEXT NOT NULL,kind TEXT NOT NULL,token_hash TEXT NOT NULL,report TEXT,note TEXT,created_at TEXT NOT NULL,reviewed_at TEXT,published_at TEXT,revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE audit(id INTEGER PRIMARY KEY,entry_id INTEGER NOT NULL,action TEXT NOT NULL,note TEXT,created_at TEXT NOT NULL);`);
  const insert=db.prepare('INSERT INTO entries(status,payload,channel_id,kind,token_hash,created_at,reviewed_at,published_at) VALUES(?,?,?,?,?,?,?,?)');
  const original=JSON.stringify(payload());
  insert.run('approved',original,'channel','record','hash','2026-01-01T00:00:00.000Z','2026-01-03T00:00:00.000Z','2026-01-03T00:01:00.000Z');
  insert.run('review',original,'channel','record','hash','2026-01-01T00:00:00.000Z',null,null);
  insert.run('approved',original,'channel','record','hash','2026-01-01T00:00:00.000Z','2026-01-03T00:00:00.000Z',null);
  const audit=db.prepare('INSERT INTO audit(entry_id,action,created_at) VALUES(?,?,?)');
  audit.run(1,'auto_approve','2026-01-01T01:00:00.000Z');audit.run(1,'edit','2026-01-03T00:00:00.000Z');
  audit.run(3,'approve','2026-01-01T02:00:00.000Z');audit.run(3,'edit','2026-01-03T00:00:00.000Z');
  db.close();
  const store=createStore(dir);t.after(()=>store.close());
  assert.equal(store.get(1).first_published_at,'2026-01-01T01:00:00.000Z');
  assert.equal(store.get(3).first_published_at,'2026-01-01T02:00:00.000Z');
  assert.equal(store.get(2).first_published_at,null);
  assert.equal(JSON.stringify(store.get(1).payload),original);assert.equal(store.get(1).status,'approved');
});
test('publication timestamps survive edits, new faster submissions get their own timestamp and hidden slower entries do not',async t=>{
  const dir=directory(t),store=createStore(path.join(dir,'db'));t.after(()=>store.close());
  const {target,records}=repo(dir);let clock='2026-01-01T01:00:00.000Z';
  const publisher=createPublisher(store,target,{push:false,now:()=>clock});
  const first=store.create(payload()).id;store.change(first,'approved',{automatic:true},'','auto_approve');
  assert.equal(store.get(first).first_published_at,null);
  await publisher.flush();assert.equal(records()[0].listedAt,clock);assert.equal(store.get(first).first_published_at,clock);
  const version=editVersion(store.get(first)),firstTime=clock;
  clock='2026-01-03T01:00:00.000Z';
  store.edit(first,{...store.get(first).payload,color:'#123456',vodUrl:'https://youtu.be/linkEdit'},version,'링크·색상 수정');
  await publisher.flush();assert.equal(records()[0].listedAt,firstTime);assert.equal(store.get(first).first_published_at,firstTime);
  const faster=store.create(payload({gameTime:{hours:1,minutes:0,seconds:0}})).id;
  store.change(faster,'approved',{},'','approve');await publisher.flush();
  assert.equal(records()[0].id,faster);assert.equal(records()[0].listedAt,clock);assert.equal(store.get(first).first_published_at,firstTime);
  const slower=store.create(payload({gameTime:{hours:3,minutes:0,seconds:0}})).id;
  store.change(slower,'approved',{},'','approve');clock='2026-01-04T01:00:00.000Z';await publisher.flush();
  assert.equal(records()[0].id,faster);assert.equal(records()[0].listedAt,'2026-01-03T01:00:00.000Z');assert.equal(store.get(slower).first_published_at,null);
  const json=JSON.parse(fs.readFileSync(path.join(target,'records.json'),'utf8'));assert.equal(json.recordSchema,2);
  // A subsequent public-data migration must reuse the timestamp too.
  delete json.recordSchema;fs.writeFileSync(path.join(target,'records.json'),JSON.stringify(json));
  await publisher.flush();assert.equal(records()[0].listedAt,'2026-01-03T01:00:00.000Z');
});
test('failed pushes do not start NEW time; a successful retry records its first publication',async t=>{
  const dir=directory(t),store=createStore(path.join(dir,'db'));t.after(()=>store.close());
  const {target,git,records}=repo(dir),remote=path.join(dir,'remote.git');
  execFileSync('git',['init','--bare',remote],{stdio:'pipe'});git('remote','add','origin',remote);git('push','-u','origin','main');
  const id=store.create(payload()).id;store.change(id,'approved',{},'','approve');
  let clock='2026-01-01T00:00:00.000Z';const publisher=createPublisher(store,target,{now:()=>clock});
  git('remote','set-url','origin',path.join(dir,'unavailable.git'));await assert.rejects(publisher.flush());
  assert.equal(store.get(id).first_published_at,null);assert.equal(store.get(id).published_at,null);
  clock='2026-01-02T00:00:00.000Z';git('remote','set-url','origin',remote);await publisher.flush();
  assert.equal(store.get(id).first_published_at,clock);assert.equal(records()[0].listedAt,clock);
});
test('an edit during publication keeps the captured first-listing time without falsely publishing the later revision',t=>{
  const dir=directory(t),store=createStore(dir);t.after(()=>store.close());
  const id=store.create(payload()).id;store.change(id,'approved',{},'','approve');
  const row=store.get(id),revision=row.revision;
  store.edit(id,{...row.payload,color:'#123456'},editVersion(row),'편집');
  const firstTime='2026-01-01T00:00:00.000Z';store.published(revision,[{id,listedAt:firstTime}]);
  assert.equal(store.get(id).published_at,null);assert.equal(store.get(id).first_published_at,firstTime);
  store.published(revision+1,[{id,listedAt:'2026-01-03T00:00:00.000Z'}]);
  assert.equal(store.get(id).first_published_at,firstTime);
});
