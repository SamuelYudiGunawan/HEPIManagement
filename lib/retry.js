"use strict";

const RETRYABLE_HTTP_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_NET_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"]);

function statusFromError(err) {
  if (!err) return null;
  if (typeof err.code === "number") return err.code;
  if (err.response && typeof err.response.status === "number") return err.response.status;
  return null;
}

// Google answers "slow down" either as 429 or as 403 with one of these
// reasons. Both are worth waiting for instead of failing.
const RATE_LIMIT_REASONS = new Set(["userRateLimitExceeded", "rateLimitExceeded", "sharingRateLimitExceeded"]);

function isRateLimit(err) {
  if (!err) return false;
  const status = statusFromError(err);
  if (status === 429) return true;
  if (status !== 403) return false;
  const reasons = [];
  (Array.isArray(err.errors) ? err.errors : []).forEach((e) => reasons.push(e && e.reason));
  const body = err.response && err.response.data && err.response.data.error;
  if (body && Array.isArray(body.errors)) body.errors.forEach((e) => reasons.push(e && e.reason));
  return reasons.some((reason) => RATE_LIMIT_REASONS.has(reason));
}

function isRetryable(err) {
  const status = statusFromError(err);
  if (status !== null && RETRYABLE_HTTP_STATUS.has(status)) return true;
  if (typeof err.code === "string" && RETRYABLE_NET_CODES.has(err.code)) return true;
  return isRateLimit(err);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Wraps a single Google API call with exponential backoff + jitter. `fn` is
// re-invoked from scratch on each attempt, so it must build its own request
// (this matters for streamed upload bodies, which can only be read once).
// Rate limits get more attempts and a longer wait (1 s, 2 s, 4 s, ...,
// capped at 20 s) than other temporary errors.
async function withRetry(fn, opts) {
  const attempts = (opts && opts.attempts) || 3;
  const baseDelayMs = (opts && opts.baseDelayMs) || 300;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const limited = isRateLimit(err);
      const maxAttempts = limited ? Math.max(attempts, 6) : attempts;
      if (i >= maxAttempts - 1 || !isRetryable(err)) throw err;
      const jitter = Math.random() * baseDelayMs;
      const wait = (limited ? 1000 : baseDelayMs) * Math.pow(2, i) + jitter;
      await delay(Math.min(wait, 20000));
    }
  }
}

module.exports = { withRetry, isRetryable, isRateLimit };
