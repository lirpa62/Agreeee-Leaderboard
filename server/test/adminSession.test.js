const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const test=require("node:test");
const {createAdminSession}=require("../src/adminSession");
test("only MFA sessions are accepted and rotating the secret revokes them",()=>{
  let now=1000;
  const a=createAdminSession("old-test-secret",()=>now);
  const token=a.issueToken();
  assert.equal(a.verifyToken(token),true);
  const expires=String(now+12*60*60_000);
  const oldFormat=`${expires}.${crypto.createHmac("sha256","old-test-secret").update(expires).digest("hex")}`;
  assert.equal(a.verifyToken(oldFormat),false);
  assert.equal(createAdminSession("new-test-secret",()=>now).verifyToken(token),false);
  assert.equal(a.verifyToken(token+".extra"),false);
  assert.equal(a.verifyToken("mfa.NaN."+"a".repeat(64)),false);
  now+=12*60*60_000;
  assert.equal(a.verifyToken(token),false);
});
