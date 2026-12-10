const crypto = require("node:crypto");
const express = require("express");
const defaultWebAuthn = require("@simplewebauthn/server");
const { createAdminAuthStore } = require("./adminAuthStore");

function cookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0,i).trim() === name) {
      try { return decodeURIComponent(part.slice(i+1)); } catch { return ""; }
    }
  }
  return "";
}

function createAdminAuth({ password, captcha, issueToken, verifyToken, rateLimit,
  origin = process.env.ADMIN_ORIGIN || "https://agreeee-api.duckdns.org",
  production = process.env.NODE_ENV === "production", store = createAdminAuthStore(),
  webauthn = defaultWebAuthn, now = () => Date.now() }) {
  const url = new URL(origin);
  if (url.origin !== origin || (production && url.protocol !== "https:")) throw new Error("Invalid ADMIN_ORIGIN");
  const rpID = url.hostname;
  const router = express.Router();
  const pending = new Map();
  const ttl = 5 * 60_000;
  const cleanup = setInterval(() => {
    for (const [id,value] of pending) if (now() >= value.expires) pending.delete(id);
  }, 60_000);
  cleanup.unref();
  const problem = (message, status = 403) => Object.assign(new Error(message), { status });
  const guard = (handler) => async (req,res) => {
    try { await handler(req,res); }
    catch (error) {
      if (!error.status) console.warn("[패스키] 검증 거부:", error.name);
      res.status(error.status || 403).json({ ok: false, error: error.status ? error.message : "패스키 확인에 실패했습니다. 로그인부터 다시 시도해 주세요." });
    }
  };
  const postOrigin = (req,res,next) => req.get("Origin") === origin ? next() : res.status(403).json({ok:false,error:"허용되지 않은 요청 출처입니다."});
  const fullSession = (req) => verifyToken(cookie(req,"admin"));
  const requireFull = (req,res,next) => fullSession(req) ? next() : res.status(401).json({ok:false,error:"로그인이 필요합니다."});
  const setCookie = (res,name,value,maxAge,path) => res.append("Set-Cookie", `${name}=${value}; HttpOnly; SameSite=Strict; Path=${path}; Max-Age=${maxAge}${production ? "; Secure" : ""}`);
  const clearPending = (req,res) => { pending.delete(cookie(req,"admin_pending")); setCookie(res,"admin_pending","",0,"/api/admin"); };
  const startPending = (req,res,value) => {
    clearPending(req,res);
    if (pending.size >= 1000) throw problem("로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.",503);
    const id = crypto.randomBytes(32).toString("base64url");
    const entry = { ...value, expires: now()+ttl };
    pending.set(id,entry);
    setCookie(res,"admin_pending",id,ttl/1000,"/api/admin");
    return entry;
  };
  const pendingFor = (req, stages, consume = false) => {
    const id = cookie(req,"admin_pending");
    const entry = pending.get(id);
    if (!entry || now() >= entry.expires || !stages.includes(entry.stage)) {
      if (id) pending.delete(id);
      throw problem("인증 단계가 만료되었습니다. 로그인부터 다시 시도해 주세요.");
    }
    if (entry.binding && (!fullSession(req) || entry.binding !== crypto.createHash("sha256").update(cookie(req,"admin")).digest("hex"))) {
      pending.delete(id); throw problem("관리자 인증이 만료되었습니다.");
    }
    if (consume) pending.delete(id);
    return entry;
  };
  const issueSession = (res) => setCookie(res,"admin",issueToken(),43200,"/");
  const authenticationOptions = () => webauthn.generateAuthenticationOptions({
    rpID, userVerification: "required", timeout: 60_000,
    allowCredentials: store.list().map(({id,transports}) => ({id,transports})),
  });
  const verifyAuthentication = async (req,entry) => {
    const credential = typeof req.body?.id === "string" && store.get(req.body.id);
    if (!credential) throw problem("등록된 패스키가 아닙니다.");
    const result = await webauthn.verifyAuthenticationResponse({ response:req.body,
      expectedChallenge:entry.challenge, expectedOrigin:origin, expectedRPID:rpID,
      credential, requireUserVerification:true });
    if (!result.verified) throw problem("패스키 인증에 실패했습니다.");
    store.advanceCounter(credential.id,credential.counter,result.authenticationInfo.newCounter);
  };
  router.use((req,res,next) => { res.setHeader("Cache-Control","no-store"); next(); });
  router.get("/login/config", (req,res) => res.json({ok:true,captcha:{enabled:captcha.isEnabled(),required:production || captcha.isEnabled(),siteKey:process.env.TURNSTILE_SITE_KEY || ""},passkeysEnrolled:store.count()>0}));
  router.post("/login", rateLimit({windowMs:15*60_000,max:10}), postOrigin, guard(async(req,res) => {
    clearPending(req,res);
    const challenge = await captcha.verify(req.body?.captchaToken,req.ip,"admin_login");
    if (!challenge.ok) throw problem(challenge.reason);
    const given = crypto.createHash("sha256").update(String(req.body?.password || "")).digest();
    const expected = crypto.createHash("sha256").update(password).digest();
    if (!crypto.timingSafeEqual(given,expected)) throw problem("비밀번호가 올바르지 않습니다.",401);
    const next = store.count() ? "authenticate" : "register";
    if (next === "register" && !store.state().setup_hash) throw problem("최초 패스키 등록 코드가 준비되지 않았습니다. SSH 관리자에게 문의해 주세요.");
    startPending(req,res,{stage:next === "register" ? "register-initial" : "authenticate-options",intent:"login"});
    res.json({ok:true,next});
  }));
  const optionsLimit = rateLimit({windowMs:15*60_000,max:30});
  router.post("/passkeys/auth/options", optionsLimit, postOrigin, guard(async(req,res) => {
    const entry = pendingFor(req,["authenticate-options","authenticate-verify"]);
    const options = await authenticationOptions();
    entry.challenge = options.challenge; entry.stage = "authenticate-verify";
    res.json({ok:true,options});
  }));
  router.post("/passkeys/auth/verify", optionsLimit, postOrigin, guard(async(req,res) => {
    const entry = pendingFor(req,["authenticate-verify"],true);
    await verifyAuthentication(req,entry);
    if (entry.intent === "add") {
      startPending(req,res,{stage:"register-add",intent:"add",binding:entry.binding});
      return res.json({ok:true,next:"register"});
    }
    setCookie(res,"admin_pending","",0,"/api/admin");
    issueSession(res); res.json({ok:true,next:"done"});
  }));
  router.post("/passkeys/register/options", optionsLimit, postOrigin, guard(async(req,res) => {
    const entry = pendingFor(req,["register-initial","register-add","register-verify"]);
    if (entry.intent === "login") {
      if (store.count() || !store.setupMatches(req.body?.setupCode)) throw problem("최초 등록 코드가 올바르지 않습니다.");
      entry.setupHash = store.state().setup_hash;
    }
    const options = await webauthn.generateRegistrationOptions({
      rpName:"리더보드 관리자", rpID, userID:new Uint8Array(Buffer.from(store.state().user_id,"base64url")),
      userName:"admin", userDisplayName:"리더보드 관리자", attestationType:"none", timeout:60_000,
      authenticatorSelection:{residentKey:"required",userVerification:"required"},
      excludeCredentials:store.list().map(({id,transports})=>({id,transports})),
    });
    entry.challenge=options.challenge; entry.stage="register-verify";
    entry.label=String(req.body?.label || "관리자 패스키").trim().slice(0,80) || "관리자 패스키";
    res.json({ok:true,options});
  }));
  router.post("/passkeys/register/verify", optionsLimit, postOrigin, guard(async(req,res) => {
    const entry=pendingFor(req,["register-verify"],true);
    const result=await webauthn.verifyRegistrationResponse({ response:req.body, expectedChallenge:entry.challenge,
      expectedOrigin:origin, expectedRPID:rpID, requireUserVerification:true });
    if (!result.verified || !result.registrationInfo?.userVerified) throw problem("사용자 확인을 포함한 패스키 등록이 필요합니다.");
    const info=result.registrationInfo;
    store.enroll(info.credential,{deviceType:info.credentialDeviceType,backedUp:info.credentialBackedUp,label:entry.label},entry.setupHash);
    setCookie(res,"admin_pending","",0,"/api/admin");
    if (entry.intent === "login") issueSession(res);
    res.json({ok:true,next:"done"});
  }));
  router.get("/passkeys",requireFull,(req,res)=>res.json({ok:true,credentials:store.list().map(({id,label,created_at,backed_up,device_type})=>({id,label,createdAt:created_at,backedUp:backed_up,deviceType:device_type}))}));
  router.post("/passkeys/add/start", optionsLimit, postOrigin, requireFull, guard(async(req,res) => {
    startPending(req,res,{stage:"authenticate-options",intent:"add",binding:crypto.createHash("sha256").update(cookie(req,"admin")).digest("hex")});
    res.json({ok:true,next:"authenticate"});
  }));
  router.post("/logout",postOrigin,(req,res)=>{ clearPending(req,res); setCookie(res,"admin","",0,"/"); res.json({ok:true}); });
  return {router,store,close:()=>clearInterval(cleanup)};
}
module.exports={createAdminAuth};
