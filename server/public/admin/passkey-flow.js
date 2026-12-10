window.AdminPasskeys = (() => {
  async function post(path, body = {}) {
    const response = await fetch(`/api/admin/${path}`, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.errors?.join(" ") || result.error || "인증 요청에 실패했습니다.");
    return result;
  }
  function available() {
    if (!window.PublicKeyCredential || !window.SimpleWebAuthnBrowser) throw new Error("이 브라우저는 패스키를 지원하지 않습니다. 최신 브라우저에서 다시 시도해 주세요.");
  }
  async function authenticate() {
    available();
    const { options } = await post("passkeys/auth/options");
    const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: options });
    return post("passkeys/auth/verify", response);
  }
  async function register(setupCode, label) {
    available();
    const { options } = await post("passkeys/register/options", { setupCode, label });
    const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options });
    return post("passkeys/register/verify", response);
  }
  return { post, authenticate, register };
})();
