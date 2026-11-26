/** Rate limits and server errors may pass; any other 4xx will fail the same way again. */
export function isRetryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500 || status === 0;
}

/**
 * Exponential backoff with full jitter: 30 s, 1 min, 2 min ... capped at
 * 1 hour, randomised so a burst of failures does not retry in lockstep.
 */
export function nextAttemptDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = 30_000 * 2 ** (attempt - 1);
  return Math.round(Math.min(base, 3_600_000) * (0.5 + random() / 2));
}
