const $ = (id) => document.getElementById(id);
let widgetId = null;
let captchaRequired = true;
let busy = false;
let nextStep = "authenticate";

function error(message) { $("error").textContent = message || ""; }
function token() { return widgetId === null ? "" : window.turnstile.getResponse(widgetId) || ""; }
function ready() { $("goBtn").disabled = busy || (captchaRequired && !token()); }
function resetCaptcha() { if (widgetId !== null) window.turnstile.reset(widgetId); ready(); }

async function init() {
  try {
    const response = await fetch("/api/admin/login/config", { cache: "no-store" });
    if (!response.ok) throw new Error("로그인 설정을 불러올 수 없습니다.");
    const config = await response.json();
    captchaRequired = config.captcha.required;
    if (!captchaRequired) { ready(); return; }
    if (!config.captcha.enabled || !config.captcha.siteKey) throw new Error("로그인 보안 설정을 확인할 수 없습니다. 관리자에게 문의해 주세요.");
    await new Promise((resolve,reject) => {
      const script=document.createElement("script");
      script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async=true; script.defer=true;
      script.onload=resolve; script.onerror=()=>reject(new Error("보안 확인을 불러오지 못했습니다. 새로고침해 주세요."));
      document.head.appendChild(script);
    });
    widgetId=window.turnstile.render("#captchaWidget",{
      sitekey:config.captcha.siteKey,action:"admin_login",language:"ko",size:"flexible",
      callback:ready,"expired-callback":resetCaptcha,
      "error-callback":()=>{ error("보안 확인에 실패했습니다. 새로고침해 주세요."); $("goBtn").disabled=true; },
    });
  } catch (err) { error(err.message); }
}

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || $("passwordStage").hidden) return;
  if (captchaRequired && !token()) { error("보안 확인을 완료해 주세요."); return; }
  busy=true; ready(); error("");
  try {
    const result=await AdminPasskeys.post("login",{password:$("password").value,captchaToken:token()});
    $("password").value="";
    nextStep=result.next;
    $("passwordStage").hidden=true;
    $("passkeyStage").hidden=false;
    $("setupCodeRow").hidden=nextStep!=="register";
    $("passkeyBtn").textContent=nextStep==="register" ? "패스키 등록" : "패스키로 인증";
    $("passkeyHint").textContent=nextStep==="register" ? "최초 등록 코드를 입력하고 사용할 패스키를 등록해 주세요." : "등록한 패스키의 지문·Face ID·PIN으로 본인을 확인해 주세요.";
    $("password").required=false;
    $("passkeyBtn").focus();
  } catch (err) { error(err.message); }
  finally { busy=false; if (!$("passwordStage").hidden) resetCaptcha(); }
});

$("passkeyBtn").addEventListener("click", async () => {
  if (busy) return;
  busy=true; $("passkeyBtn").disabled=true; error("");
  try {
    const result=nextStep==="register" ? await AdminPasskeys.register($("setupCode").value) : await AdminPasskeys.authenticate();
    if (result.next!=="done") throw new Error("인증을 완료하지 못했습니다. 처음부터 다시 시도해 주세요.");
    $("setupCode").value="";
    const entry=new URLSearchParams(location.search).get('entry') || '';
    location.href=/^[1-9]\d{0,9}$/.test(entry)?`/admin/nowloading.html?entry=${entry}`:'/admin/';
  } catch (err) { error(err.name==="NotAllowedError" ? "패스키 확인이 취소됐거나 시간이 지났습니다. 다시 시도해 주세요." : err.message); }
  finally { busy=false; $("passkeyBtn").disabled=false; }
});
$("restartBtn").addEventListener("click",()=>location.reload());
init();
