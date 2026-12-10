const assert = require("node:assert/strict");
const test = require("node:test");
const modulePath = require.resolve("../src/chzzk");
const channelId = "0123456789abcdef0123456789abcdef";
const image = "https://nng-phinf.pstatic.net/example/profile.png";

function mockChannelApi(t, content) {
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    json: async () => ({ content }),
  }));
  return require(modulePath);
}

test("name search preserves partner image and grade with follower counts", async t => {
  const chzzk = mockChannelApi(t, { data: [{ channel: {
    channelId, channelName: "파트너", followerCount: 12000,
    channelImageUrl: image, verifiedMark: true, verifiedMarkType: "PARTNER",
  } }] });
  const result = await chzzk.searchChannelByName("파트너");
  assert.equal(result.status, "exact");
  assert.equal(result.channel.channelImageUrl, image);
  assert.equal(result.channel.verifiedMarkType, "PARTNER");
  assert.equal(result.channel.followerCount, 12000);
  assert.equal(result.channel.verified, true);
  assert.equal(result.candidates[0].verifiedMarkType, "PARTNER");
});

test("challenger grade is independent of the old verified flag and unknown grades stay empty", async t => {
  const chzzk = mockChannelApi(t, { data: [
    { channel: { channelId, channelName: "챌린저", followerCount: 5000, verifiedMark: false, verifiedMarkType: "CHALLENGER" } },
    { channel: { channelId: "abcdef0123456789abcdef0123456789", channelName: "일반", followerCount: 3000, verifiedMarkType: "UNKNOWN" } },
  ] });
  const { candidates } = await chzzk.searchChannelByName("후보");
  assert.equal(candidates[0].verifiedMarkType, "CHALLENGER");
  assert.equal(candidates[0].verified, false);
  assert.equal(candidates[0].channelImageUrl, null);
  assert.equal(candidates[1].verifiedMarkType, null);
});

test("channel URL lookup returns the same profile metadata as search", async t => {
  const chzzk = mockChannelApi(t, {
    channelId, channelName: "챌린저", followerCount: 6000,
    channelImageUrl: image, verifiedMark: true, verifiedMarkType: "CHALLENGER",
  });
  const result = await chzzk.resolveChannel({ channelUrl: `https://chzzk.naver.com/${channelId}` });
  assert.equal(result.status, "exact");
  assert.equal(result.channel.channelImageUrl, image);
  assert.equal(result.channel.verifiedMarkType, "CHALLENGER");
  assert.equal(result.channel.followerCount, 6000);
});
