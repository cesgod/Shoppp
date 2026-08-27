import { createHash } from "node:crypto";
import { prisma } from "./db";
import { createLogger, describeError } from "./logger";
import { ProviderError, RateLimitError, isRetryable } from "./errors";

const log = createLogger("http");

/**
 * Shared outbound-request machinery: retry with exponential backoff and jitter,
 * a token-bucket limiter per provider, and a database-backed response cache.
 *
 * These live together because they must compose in a specific order on every
 * call: cache lookup → rate-limit gate → request → retry. Getting that order
 * wrong (e.g. consuming a rate-limit token on a cache hit) is what makes
 * research runs expensive, so the composition is done once in `cachedJson`
 * rather than per client.
 */

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

interface Bucket {
  tokens: number;
  capacity: number;
  refillPerMs: number;
  lastRefill: number;
  /** Set when the provider explicitly told us to back off. */
  blockedUntil: number;
}

const buckets = new Map<string, Bucket>();

export interface RateLimitConfig {
  /** Sustained requests permitted per interval. */
  requests: number;
  /** Interval length in milliseconds. */
  intervalMs: number;
  /** Burst allowance; defaults to `requests`. */
  burst?: number;
}

export function configureRateLimit(provider: string, cfg: RateLimitConfig): void {
  const capacity = cfg.burst ?? cfg.requests;
  buckets.set(provider, {
    tokens: capacity,
    capacity,
    refillPerMs: cfg.requests / cfg.intervalMs,
    lastRefill: Date.now(),
    blockedUntil: 0,
  });
}

/** Tell the limiter a provider asked us to stop until a point in time. */
export function noteRateLimited(provider: string, retryAfterMs: number): void {
  const bucket = buckets.get(provider);
  if (bucket) {
    bucket.blockedUntil = Date.now() + retryAfterMs;
    bucket.tokens = 0;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the provider's bucket has a token, then consume it. */
export async function acquireToken(provider: string): Promise<void> {
  const bucket = buckets.get(provider);
  if (!bucket) return; // Unlimited unless configured.

  // Honour an explicit backoff window first.
  const blockedFor = bucket.blockedUntil - Date.now();
  if (blockedFor > 0) {
    log.warn("waiting out provider backoff", { provider, waitMs: blockedFor });
    await sleep(blockedFor);
  }

  for (;;) {
    const now = Date.now();
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + (now - bucket.lastRefill) * bucket.refillPerMs);
    bucket.lastRefill = now;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return;
    }

    // Wait for exactly one token to become available.
    await sleep(Math.max(25, Math.ceil((1 - bucket.tokens) / bucket.refillPerMs)));
  }
}

// ---------------------------------------------------------------------------
// Retry
// ---------------------------------------------------------------------------

export interface RetryConfig {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

/**
 * Retry with exponential backoff and full jitter. Only retries errors that
 * `isRetryable` accepts, so an auth failure or a validation error fails fast
 * instead of hammering the provider.
 */
export async function withRetry<T>(
  label: string,
  fn: (attempt: number) => Promise<T>,
  cfg: RetryConfig = {},
): Promise<T> {
  const attempts = cfg.attempts ?? 3;
  const base = cfg.baseDelayMs ?? 500;
  const max = cfg.maxDelayMs ?? 15_000;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt === attempts || !isRetryable(err)) throw err;

      // A provider-specified retry window always wins over our own backoff.
      const explicit = err instanceof RateLimitError ? err.retryAfterMs : undefined;
      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const delay = explicit ?? Math.random() * backoff;

      log.warn("retrying after failure", {
        label,
        attempt,
        attempts,
        delayMs: Math.round(delay),
        error: describeError(err).message,
      });
      await sleep(delay);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

export function cacheKey(provider: string, endpoint: string, params: unknown): string {
  const hash = createHash("sha256").update(JSON.stringify({ endpoint, params })).digest("hex").slice(0, 32);
  return `${provider}:${endpoint}:${hash}`;
}

export interface CacheStats {
  hits: number;
  misses: number;
}

/** Read a cached payload, or null when absent or expired. */
export async function readCache<T>(key: string): Promise<T | null> {
  const row = await prisma.apiCache.findUnique({ where: { cacheKey: key } });
  if (!row) return null;

  if (row.expiresAt.getTime() <= Date.now()) {
    await prisma.apiCache.delete({ where: { id: row.id } }).catch(() => undefined);
    return null;
  }

  // Best-effort hit accounting; never fail a request over telemetry.
  prisma.apiCache
    .update({ where: { id: row.id }, data: { hits: { increment: 1 } } })
    .catch(() => undefined);

  try {
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

export async function writeCache(key: string, provider: string, endpoint: string, value: unknown, ttlMs: number) {
  const payload = JSON.stringify(value);
  const expiresAt = new Date(Date.now() + ttlMs);
  await prisma.apiCache
    .upsert({
      where: { cacheKey: key },
      create: { cacheKey: key, provider, endpoint, payload, expiresAt },
      update: { payload, expiresAt, provider, endpoint },
    })
    .catch((err) => log.warn("cache write failed", { key, error: describeError(err).message }));
}

export async function purgeExpiredCache(): Promise<number> {
  const { count } = await prisma.apiCache.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  return count;
}

// ---------------------------------------------------------------------------
// Composed request
// ---------------------------------------------------------------------------

export interface JsonRequest {
  provider: string;
  endpoint: string;
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: unknown;
  /** Cache TTL. 0 disables caching (always use 0 for writes). */
  cacheTtlMs?: number;
  /** Params folded into the cache key beyond the URL and body. */
  cacheParams?: unknown;
  retry?: RetryConfig;
  timeoutMs?: number;
  onCacheHit?: () => void;
  onRequest?: () => void;
}

/**
 * Perform a JSON request with caching, rate limiting and retry composed in the
 * correct order. Returns parsed JSON; transport-level failures are normalised
 * into ProviderError / RateLimitError so callers handle one taxonomy.
 */
export async function cachedJson<T>(req: JsonRequest): Promise<T> {
  const method = req.method ?? "GET";
  const canCache = (req.cacheTtlMs ?? 0) > 0 && method === "GET";
  const key = cacheKey(req.provider, req.endpoint, req.cacheParams ?? { url: req.url, body: req.body });

  if (canCache) {
    const hit = await readCache<T>(key);
    if (hit !== null) {
      req.onCacheHit?.();
      log.debug("cache hit", { provider: req.provider, endpoint: req.endpoint });
      return hit;
    }
  }

  const result = await withRetry(
    `${req.provider}:${req.endpoint}`,
    async () => {
      await acquireToken(req.provider);
      req.onRequest?.();

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), req.timeoutMs ?? 30_000);

      let response: Response;
      try {
        response = await fetch(req.url, {
          method,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...req.headers,
          },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: controller.signal,
        });
      } catch (err) {
        const { message } = describeError(err);
        // AbortError means our own timeout fired.
        throw new ProviderError(req.provider, /abort/i.test(message) ? "request timed out" : message, {
          endpoint: req.endpoint,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (response.status === 429) {
        const header = response.headers.get("retry-after");
        const retryAfterMs = header ? Number(header) * 1000 : 5_000;
        noteRateLimited(req.provider, retryAfterMs);
        throw new RateLimitError(req.provider, retryAfterMs);
      }

      const text = await response.text();

      if (!response.ok) {
        throw new ProviderError(req.provider, `HTTP ${response.status}`, {
          endpoint: req.endpoint,
          httpStatus: response.status,
          // Truncated: upstream error bodies can be large and may echo input.
          body: text.slice(0, 500),
        });
      }

      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ProviderError(req.provider, "response was not valid JSON", {
          endpoint: req.endpoint,
          body: text.slice(0, 300),
        });
      }
    },
    req.retry,
  );

  if (canCache) {
    await writeCache(key, req.provider, req.endpoint, result, req.cacheTtlMs!);
  }
  return result;
}
