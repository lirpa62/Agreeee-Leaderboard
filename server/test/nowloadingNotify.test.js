const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');

test('NowLoading Discord payload includes evidence and manual review state without mentions',async()=>{
  const sent=[],module={exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/notify'),'utf8'),{module,process:{env:{DISCORD_WEBHOOK_URL:'https://webhook.invalid/test',ADMIN_PUBLIC_URL:'https://admin.test/admin/'}},URL,AbortController,setTimeout,clearTimeout,console,fetch:async(url,options)=>{sent.push({url,payload:JSON.parse(options.body)});return {ok:true,status:204};}});
  module.exports.notifyNowloadingSubmission({streamerName:'@everyone 테스트',kind:'shortcut',gameTime:'2:00:27',clearDate:'2026-01-01',channelUrl:'https://chzzk.naver.com/'+ 'a'.repeat(32),vodUrl:'https://chzzk.naver.com/video/12345'},{id:42,status:'review'});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(sent.length,1);const payload=sent[0].payload;
  assert.deepEqual(payload.allowed_mentions.parse,[]);const embed=payload.embeds[0];
  assert.equal(embed.url,'https://admin.test/admin/nowloading.html');assert.match(embed.title,/#42/);
  assert.equal(embed.fields.find(field=>field.name==='리그').value,'풍선컵');
  assert.equal(embed.fields.find(field=>field.name==='처리 상태').value,'관리자 수동 승인 대기');
  assert.equal(embed.fields.find(field=>field.name==='다시보기').value,'https://chzzk.naver.com/video/12345');
});
