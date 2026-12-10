const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const test=require("node:test");
const express=require("express");
const {createAdminAuth}=require("../src/adminAuth");
const {createAdminAuthStore}=require("../src/adminAuthStore");
const {createAdminSession}=require("../src/adminSession");
const rateLimit=require("../src/rateLimit");
const hash=value=>crypto.createHash("sha256").update(value).digest("hex");

async function fixture(t,{captchaOK=true,userVerified=true,authenticationVerified=true}={}) {
  let now=Date.now();
  const store=createAdminAuthStore(":memory:");
  const calls=[];
  const webauthn={
    generateRegistrationOptions:async options=>{calls.push({registrationOptions:options});return {challenge:"registration-challenge",user:{id:"test"}};},
    verifyRegistrationResponse:async options=>{calls.push({registrationVerify:options});return {verified:true,registrationInfo:{userVerified,credential:{id:options.response.id,publicKey:new Uint8Array([1,2,3]),counter:0,transports:["internal"]},credentialDeviceType:"multiDevice",credentialBackedUp:true}};},
    generateAuthenticationOptions:async options=>{calls.push({authenticationOptions:options});return {challenge:"authentication-challenge"};},
    verifyAuthenticationResponse:async options=>{calls.push({authenticationVerify:options});return {verified:authenticationVerified,authenticationInfo:{newCounter:1}};},
  };
  const app=express(); app.use(express.json());
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  const origin=`http://localhost:${server.address().port}`;
  const session=createAdminSession("test-session-secret",()=>now);
  const captcha={isEnabled:()=>true,verify:async(...args)=>{calls.push({captcha:args});return captchaOK ? {ok:true}:{ok:false,reason:"captcha rejected"};}};
  const auth=createAdminAuth({password:"test-password",captcha,...session,rateLimit,origin,production:false,store,webauthn,now:()=>now});
  app.use("/api/admin",auth.router);
  t.after(async()=>{auth.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();});
  const jar=new Map();
  async function request(route,body={},extra={}) {
    const response=await fetch(origin+"/api/admin"+route,{method:extra.method || "POST",headers:{Origin:extra.origin || origin,"Content-Type":"application/json",Cookie:[...jar].map(([k,v])=>`${k}=${v}`).join(";")},...(extra.method==="GET"?{}:{body:JSON.stringify(body)})});
    const cookies=response.headers.getSetCookie();
    for (const value of cookies) {const [pair]=value.split(";");const split=pair.indexOf("=");jar.set(pair.slice(0,split),pair.slice(split+1));}
    return {status:response.status,body:await response.json(),cookies};
  }
  const login=()=>request("/login",{password:"test-password",captchaToken:"captcha-token"});
  async function enroll(id="test-key") {
    store.beginSetup(hash("owner-code")); await login();
    assert.equal((await request("/passkeys/register/options",{setupCode:"owner-code"})).status,200);
    return request("/passkeys/register/verify",{id});
  }
  return {request,login,enroll,store,calls,jar,origin,session,advance:ms=>{now+=ms;}};
}

test("password alone cannot issue an admin session or enroll without SSH authorization",async(t)=>{
  const f=await fixture(t);
  assert.equal((await f.login()).status,403);
  assert.equal(f.jar.has("admin"),false);
  f.store.beginSetup(hash("owner-code"));
  assert.equal((await f.login()).body.next,"register");
  assert.equal(f.jar.has("admin"),false);
  assert.equal((await f.request("/passkeys",{}, {method:"GET"})).status,401);
  assert.equal((await f.request("/passkeys/register/options",{setupCode:"wrong-code"})).status,403);
  assert.equal(f.store.count(),0);
  assert.equal(f.calls.find(x=>x.captcha).captcha[2],"admin_login");
});
test("admin Turnstile failure and foreign origins are refused before MFA starts",async(t)=>{
  const f=await fixture(t,{captchaOK:false});
  assert.equal((await f.login()).status,403);
  assert.equal((await f.request("/login",{}, {origin:"https://untrusted.example"})).status,403);
  assert.equal(f.jar.has("admin"),false);
});
test("initial registration requires user verification and consumes its challenge",async(t)=>{
  const f=await fixture(t);
  const result=await f.enroll(); assert.equal(result.status,200);
  assert.equal(f.session.verifyToken(f.jar.get("admin")),true);
  assert.equal(f.store.count(),1);
  assert.equal((await f.request("/passkeys/register/verify",{id:"replayed"})).status,403);
  assert.equal(f.store.count(),1);
  const options=f.calls.find(x=>x.registrationOptions).registrationOptions;
  assert.equal(options.authenticatorSelection.userVerification,"required");
  assert.equal(f.calls.find(x=>x.registrationVerify).registrationVerify.requireUserVerification,true);
});
test("a registration without verified biometrics or PIN cannot issue an admin session",async(t)=>{
  const f=await fixture(t,{userVerified:false});
  assert.equal((await f.enroll()).status,403);
  assert.equal(f.store.count(),0); assert.equal(f.jar.has("admin"),false);
});
test("MFA completion, challenge reuse, and additional enrollment require the correct session",async(t)=>{
  const f=await fixture(t); await f.enroll();
  await f.request("/logout"); assert.equal(f.jar.get("admin"),"");
  assert.equal((await f.login()).body.next,"authenticate");
  assert.equal((await f.request("/passkeys",{}, {method:"GET"})).status,401);
  await f.request("/passkeys/auth/options");
  assert.equal((await f.request("/passkeys/auth/verify",{id:"test-key"})).status,200);
  assert.equal(f.session.verifyToken(f.jar.get("admin")),true);
  assert.equal((await f.request("/passkeys/auth/verify",{id:"test-key"})).status,403);
  const verification=f.calls.find(x=>x.authenticationVerify).authenticationVerify;
  assert.equal(verification.requireUserVerification,true);assert.equal(verification.expectedOrigin,f.origin);assert.equal(verification.expectedRPID,"localhost");
  assert.equal((await f.request("/passkeys/register/options",{})).status,403);
  await f.request("/passkeys/add/start"); await f.request("/passkeys/auth/options");
  assert.equal((await f.request("/passkeys/auth/verify",{id:"test-key"})).body.next,"register");
  await f.request("/passkeys/register/options",{label:"Backup key"});
  assert.equal((await f.request("/passkeys/register/verify",{id:"backup-key"})).status,200);
  assert.equal(f.store.count(),2);
});
test("failed passkey authentication and expired pending stages cannot issue a session",async(t)=>{
  const f=await fixture(t,{authenticationVerified:false}); await f.enroll();await f.request("/logout");
  await f.login(); await f.request("/passkeys/auth/options");
  assert.equal((await f.request("/passkeys/auth/verify",{id:"test-key"})).status,403);
  assert.equal(f.jar.get("admin"),"");
  await f.login();f.advance(5*60_000);
  assert.equal((await f.request("/passkeys/auth/options")).status,403);
});
