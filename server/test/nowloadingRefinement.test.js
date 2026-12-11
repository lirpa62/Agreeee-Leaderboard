const test=require('node:test');
const assert=require('node:assert/strict');
const {decide}=require('../src/nowloadingRules');
test('short result screens still require independent confirmations after a dense retry',()=>{
  const payload={kind:'record',channelId:'channel',seconds:37553,isRetry:false,hasTrueEndingBadge:false};
  const coarse={frame:'clip:main-0021.png',seconds:37553,confidence:94.9,passes:3};
  const base={channelId:'channel',followers:112193,nameMatch:true,clearBadgeFrames:[{frame:'badge:1'},{frame:'badge:2'}],times:[coarse]};
  assert.equal(decide(payload,base).approved,false);
  const refined=[{frame:'clip:refine-0002.png',seconds:37553},{frame:'clip:refine-0003.png',seconds:37553}];
  assert.equal(decide(payload,{...base,times:[coarse,...refined]}).approved,true);
  assert.equal(decide(payload,{...base,times:[coarse,coarse,coarse]}).approved,false);
  assert.equal(decide(payload,{...base,times:[coarse,...refined,{frame:'conflict',seconds:37554}]}).approved,false);
  assert.equal(decide({...payload,seconds:37554},{...base,times:[coarse,...refined]}).approved,false);
  assert.equal(decide(payload,{...base,clearBadgeFrames:[],times:[coarse,...refined]}).approved,false);
  assert.equal(decide(payload,{...base,followers:2999,times:[coarse,...refined]}).approved,false);
});
