const test=require('node:test'),assert=require('node:assert/strict');
const {publicRecords}=require('../src/nowloadingRules');
const channelId='a'.repeat(32),listedAt='2026-12-14T01:00:00Z';
function run(id,ticks,extra={}){return {id,status:'approved',first_published_at:listedAt,payload:{kind:'speedrun',channelId,streamerName:'검증',seconds:ticks/100,centiseconds:ticks,gameTime:`old`,clearDate:'2026-12-11',hasClearBadge:true,...extra}};}
test('first speedrun has zero improvements and no previous record',()=>{
 const [row]=publicRecords([run(1,120000)]);assert.equal(row.speedrunUpdateCount,0);assert.equal(row.speedrunPrevious,undefined);
});
test('personal best history is independent of input order and clear dates and preserves hundredths',()=>{
 const entries=[run(3,119645,{clearDate:'2026-12-10'}),run(1,120001),run(2,120000)];
 const [row]=publicRecords(entries);assert.equal(row.id,3);assert.equal(row.speedrunUpdateCount,2);
 assert.deepEqual(row.speedrunPrevious,{id:2,centiseconds:120000,gameTime:'0:20:00.00',clearDate:'2026-12-11'});assert.equal(row.speedrunPrevious.centiseconds-row.centiseconds,355);assert.equal(row.listedAt,listedAt);
});
test('ties and slower approved attempts do not count as improvements; revocation recomputes remaining history',()=>{
 const entries=[run(1,130000),run(2,130000),run(3,140000),run(4,120000),run(5,110000)];
 let [row]=publicRecords(entries);assert.equal(row.speedrunUpdateCount,2);assert.equal(row.speedrunPrevious.id,4);
 [row]=publicRecords(entries.filter(entry=>entry.id!==5));assert.equal(row.id,4);assert.equal(row.speedrunUpdateCount,1);assert.equal(row.speedrunPrevious.id,1);
});
test('speedrun achievement count follows the channel into hall records without confusing loading time with speedrun time',()=>{
 const entries=[run(1,120000),run(2,119999),{id:3,payload:{kind:'record',channelId,streamerName:'검증',seconds:10000,gameTime:'2:46:40',clearDate:'2026-12-11',hasClearBadge:true}}];
 const row=publicRecords(entries).find(row=>row.kind==='record');assert.equal(row.speedrunUpdateCount,1);assert.equal(row.hasSpeedrun,true);assert.equal(row.speedrunPrevious,undefined);assert.equal(row.seconds,10000);
});
