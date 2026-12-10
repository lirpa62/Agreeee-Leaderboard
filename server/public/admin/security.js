const button=document.getElementById("addPasskeyBtn");
const error=document.getElementById("securityError");
const status=document.getElementById("securityStatus");
let authorized=false;
async function refresh() {
  const response=await fetch("/api/admin/passkeys",{cache:"no-store"});
  if (response.status===401) { location.href="/admin/login.html"; return; }
  const result=await response.json();
  if (!result.ok) throw new Error("패스키 목록을 불러올 수 없습니다.");
  const list=document.getElementById("passkeyList"); list.replaceChildren();
  for (const key of result.credentials) {
    const item=document.createElement("li"); item.textContent=`${key.label} · 등록 ${key.createdAt} UTC`; list.appendChild(item);
  }
}
button.addEventListener("click",async()=>{
  button.disabled=true; error.textContent="";
  try {
    if (!authorized) {
      await AdminPasskeys.post("passkeys/add/start");
      const result=await AdminPasskeys.authenticate();
      if (result.next!=="register") throw new Error("추가 등록 권한을 확인하지 못했습니다.");
      authorized=true; button.textContent="새 패스키 등록";
      status.textContent="본인 확인을 마쳤습니다. 새 패스키 등록을 눌러 예비 기기나 보안 키를 선택하세요.";
    } else {
      await AdminPasskeys.register(undefined,document.getElementById("passkeyLabel").value);
      authorized=false; button.textContent="패스키 추가 등록";
      status.textContent="패스키를 추가했습니다."; await refresh();
    }
  } catch (err) { error.textContent=err.name==="NotAllowedError" ? "패스키 확인이 취소됐습니다. 다시 시도해 주세요." : err.message; }
  finally { button.disabled=false; }
});
refresh().catch(err=>{error.textContent=err.message;});
