const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

/** Up to a tenth longer, so that several processes spread out. */
export function jitter(ms: number): number {
    return Math.round(ms * (1 + Math.random() / 10));
}

/** How long to wait after a number of failures in a row. */
export function retryDelay(
    failures: number,
    retryAfterMs: number | null,
    intervalMs: number,
): number {
    const delay =
        retryAfterMs === null
            ? Math.min(jitter(intervalMs * 2 ** (failures - 1)), MAX_BACKOFF_MS)
            : Math.min(jitter(retryAfterMs), MAX_RETRY_AFTER_MS);
    return Math.max(delay, intervalMs);
}
