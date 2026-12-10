/** Each middleware owns its counters so unrelated API requests cannot consume its limit. */
function rateLimit({ windowMs, max, onLimit = () => {} }) {
  const buckets = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [ip, bucket] of buckets) {
      if (now >= bucket.reset) buckets.delete(ip);
    }
  }, 60_000).unref();

  return (req, res, next) => {
    const now = Date.now();
    let bucket = buckets.get(req.ip);
    if (!bucket || now >= bucket.reset) {
      bucket = { count: 0, reset: now + windowMs };
      buckets.set(req.ip, bucket);
    }
    bucket.count++;
    if (bucket.count > max) {
      const wait = Math.ceil((bucket.reset - now) / 1000);
      onLimit();
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({
        ok: false,
        errors: [`요청이 너무 잦습니다. ${wait}초 후 다시 시도해 주세요.`],
      });
    }
    next();
  };
}

module.exports = rateLimit;
