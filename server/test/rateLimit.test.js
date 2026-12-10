const assert = require("node:assert/strict");
const test = require("node:test");
const rateLimit = require("../src/rateLimit");

function request(middleware, ip = "203.0.113.1") {
  const result = { headers: {}, next: false };
  const res = {
    setHeader(name, value) { result.headers[name] = value; },
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; },
  };
  middleware({ ip }, res, () => { result.next = true; });
  return result;
}

test("lookup traffic cannot consume a submission limit or replace its time window", (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const lookup = rateLimit({ windowMs: 60_000, max: 60 });
  const submission = rateLimit({ windowMs: 600_000, max: 5 });
  for (let n = 0; n < 30; n++) assert.equal(request(lookup).next, true);
  for (let n = 0; n < 5; n++) assert.equal(request(submission).next, true);
  assert.equal(request(submission).status, 429);
  now += 60_000;
  assert.equal(request(lookup).next, true);
  assert.equal(request(submission).status, 429);
});

test("each IP has an independent limit", () => {
  const limiter = rateLimit({ windowMs: 600_000, max: 1 });
  assert.equal(request(limiter, "203.0.113.1").next, true);
  assert.equal(request(limiter, "203.0.113.1").status, 429);
  assert.equal(request(limiter, "203.0.113.2").next, true);
});

test("429 states the remaining wait without extending the window", (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  let notifications = 0;
  const limiter = rateLimit({ windowMs: 600_000, max: 1, onLimit: () => notifications++ });
  request(limiter);
  now += 1250;
  const rejected = request(limiter);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers["Retry-After"], "599");
  assert.match(rejected.body.errors[0], /599초/);
  assert.equal(rejected.next, false);
  assert.equal(notifications, 1);
  now += 10_000;
  assert.equal(request(limiter).headers["Retry-After"], "589");
});

test("the limit resets exactly at the end of the configured window", (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const limiter = rateLimit({ windowMs: 600_000, max: 1 });
  assert.equal(request(limiter).next, true);
  now += 599_999;
  assert.equal(request(limiter).status, 429);
  now++;
  assert.equal(request(limiter).next, true);
});
