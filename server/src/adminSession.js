const crypto = require("node:crypto");
function createAdminSession(secret, now = () => Date.now()) {
  if (typeof secret !== "string" || !secret) throw new Error("Session secret is required");
  const sign = (expires) => crypto.createHmac("sha256",secret).update(`admin-mfa:${expires}`).digest("hex");
  const issueToken = () => {
    const expires=String(now()+12*60*60_000);
    return `mfa.${expires}.${sign(expires)}`;
  };
  const verifyToken = (value) => {
    const parts=String(value || "").split(".");
    if (parts.length!==3 || parts[0]!=="mfa" || !/^\d+$/.test(parts[1]) || !/^[a-f0-9]{64}$/.test(parts[2])) return false;
    if (!Number.isSafeInteger(Number(parts[1])) || Number(parts[1])<=now()) return false;
    return crypto.timingSafeEqual(Buffer.from(parts[2]),Buffer.from(sign(parts[1])));
  };
  return {issueToken,verifyToken};
}
module.exports={createAdminSession};
