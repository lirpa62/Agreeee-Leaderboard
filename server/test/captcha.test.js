const assert = require("node:assert/strict");
const test = require("node:test");

const modulePath = require.resolve("../src/captcha");
const trusted = {
  success: true,
  action: "record_submission",
  hostname: "agreeee-leaderboard.netlify.app",
};

function loadCaptcha(t, options = {}) {
  const env = {
    NODE_ENV: "production",
    TURNSTILE_SECRET: "unit-test-secret",
    TURNSTILE_HOSTNAMES: "agreeee-leaderboard.netlify.app,nowloading-leaderboard.pages.dev",
    TURNSTILE_ADMIN_HOSTNAMES: "agreeee-api.duckdns.org",
    ...options.env,
  };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  delete require.cache[modulePath];
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete require.cache[modulePath];
  });
  const requests = [];
  const responses = [...(options.responses || [trusted])];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    requests.push({ url, request });
    if (options.fetchError) throw options.fetchError;
    return {
      ok: options.httpOK !== false,
      json: async () => {
        if (options.jsonError) throw new SyntaxError("Invalid JSON");
        return responses.shift();
      },
    };
  });
  return { captcha: require(modulePath), requests };
}

test("valid token requires matching action and an approved frontend hostname", async (t) => {
  const { captcha, requests } = loadCaptcha(t);
  assert.deepEqual(await captcha.verify("fresh-token", "203.0.113.10"), { ok: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.equal(requests[0].request.method, "POST");
  assert.equal(requests[0].request.body.get("secret"), "unit-test-secret");
  assert.equal(requests[0].request.body.get("response"), "fresh-token");
  assert.equal(requests[0].request.body.get("remoteip"), "203.0.113.10");
  assert.ok(requests[0].request.signal);
});

test("Pages hostname is also accepted", async (t) => {
  const { captcha } = loadCaptcha(t, { responses: [{ ...trusted, hostname: "nowloading-leaderboard.pages.dev" }] });
  assert.equal((await captcha.verify("token")).ok, true);
});

for (const [label, result] of [
  ["wrong action", { ...trusted, action: "login" }],
  ["missing action", { ...trusted, action: undefined }],
  ["unapproved hostname", { ...trusted, hostname: "untrusted.example" }],
  ["missing hostname", { ...trusted, hostname: undefined }],
  ["non-boolean success", { ...trusted, success: "true" }],
]) {
  test(`rejects ${label} even when the provider response is otherwise valid`, async (t) => {
    const { captcha } = loadCaptcha(t, { responses: [result] });
    assert.equal((await captcha.verify("token")).ok, false);
  });
}

test("production refuses localhost tokens even if localhost is accidentally configured", async (t) => {
  const { captcha } = loadCaptcha(t, {
    env: { TURNSTILE_HOSTNAMES: "localhost,agreeee-leaderboard.netlify.app" },
    responses: [{ ...trusted, hostname: "localhost" }],
  });
  assert.equal((await captcha.verify("token")).ok, false);
});

test("missing production secret cannot disable validation", async (t) => {
  const { captcha, requests } = loadCaptcha(t, { env: { TURNSTILE_SECRET: "" } });
  assert.equal((await captcha.verify("token")).ok, false);
  assert.equal(requests.length, 0);
});

test("missing hostname configuration refuses the request before Siteverify", async (t) => {
  const { captcha, requests } = loadCaptcha(t, { env: { TURNSTILE_HOSTNAMES: "" } });
  assert.equal((await captcha.verify("token")).ok, false);
  assert.equal(requests.length, 0);
});

test("development can run without a secret", async (t) => {
  const { captcha, requests } = loadCaptcha(t, { env: { NODE_ENV: "development", TURNSTILE_SECRET: "" } });
  assert.deepEqual(await captcha.verify(""), { ok: true, reason: "disabled" });
  assert.equal(requests.length, 0);
});

test("non-string, missing, and oversized tokens never reach Siteverify", async (t) => {
  const { captcha, requests } = loadCaptcha(t);
  for (const token of [undefined, null, 123, {}, "", " ", "x".repeat(2049)]) {
    assert.equal((await captcha.verify(token)).ok, false);
  }
  assert.equal(requests.length, 0);
});

test("provider rejection is refused and cannot be bypassed by matching metadata", async (t) => {
  const { captcha } = loadCaptcha(t, { responses: [{ ...trusted, success: false, "error-codes": ["invalid-input-response"] }] });
  assert.equal((await captcha.verify("token")).ok, false);
});

test("provider reports token reuse after the initial validation", async (t) => {
  const { captcha } = loadCaptcha(t, { responses: [trusted, { success: false, "error-codes": ["timeout-or-duplicate"] }] });
  assert.equal((await captcha.verify("token")).ok, true);
  const reused = await captcha.verify("token");
  assert.equal(reused.ok, false);
  assert.match(reused.reason, /만료/);
});

for (const [label, options] of [
  ["network failure", { fetchError: new Error("network failure") }],
  ["timeout", { fetchError: Object.assign(new Error("timeout"), { name: "AbortError" }) }],
  ["HTTP failure", { httpOK: false }],
  ["invalid JSON", { jsonError: true }],
]) {
  test(`${label} refuses submission`, async (t) => {
    const { captcha } = loadCaptcha(t, options);
    assert.equal((await captcha.verify("token")).ok, false);
  });
}


test("admin login requires its own action and API hostname", async (t) => {
  const { captcha } = loadCaptcha(t, { responses: [
    { ...trusted, action: "admin_login", hostname: "agreeee-api.duckdns.org" },
    { ...trusted, action: "record_submission", hostname: "agreeee-api.duckdns.org" },
    { ...trusted, action: "admin_login" },
    { ...trusted, hostname: "agreeee-api.duckdns.org" },
  ] });
  assert.equal((await captcha.verify("token", undefined, "admin_login")).ok, true);
  assert.equal((await captcha.verify("token", undefined, "admin_login")).ok, false);
  assert.equal((await captcha.verify("token", undefined, "admin_login")).ok, false);
  assert.equal((await captcha.verify("token")).ok, false);
});
