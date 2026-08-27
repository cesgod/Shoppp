import { env, isConfigured } from "../env";
import { createLogger, describeError } from "../logger";
import { AuthError, IntegrationNotConfiguredError, ProviderError, RateLimitError } from "../errors";
import { configureRateLimit, noteRateLimited, withRetry, acquireToken } from "../http";

const log = createLogger("shopify");

/**
 * Shopify Admin GraphQL client.
 *
 * GraphQL only — the REST Admin API product endpoints are legacy as of the
 * 2024-04 release and are not used anywhere in this system.
 *
 * Shopify meters GraphQL by query cost against a leaky bucket rather than by
 * request count, so this client reads `extensions.cost.throttleStatus` from
 * every response and pauses when the bucket runs low. That is more reliable
 * than a fixed request-per-second cap, which would either throttle us
 * needlessly on cheap queries or overrun the bucket on expensive ones.
 */

// A conservative floor; the adaptive throttle below does the real work.
configureRateLimit("shopify", { requests: 4, intervalMs: 1_000, burst: 6 });

export interface ShopifyCredentials {
  shopDomain: string;
  token: string;
  apiVersion: string;
}

function credentials(): ShopifyCredentials {
  const e = env();
  if (!e.SHOPIFY_SHOP_DOMAIN || !e.SHOPIFY_ADMIN_TOKEN) {
    throw new IntegrationNotConfiguredError("Shopify Admin API", [
      "SHOPIFY_SHOP_DOMAIN",
      "SHOPIFY_ADMIN_TOKEN",
    ]);
  }
  // Accept either "my-shop" or "my-shop.myshopify.com".
  const domain = e.SHOPIFY_SHOP_DOMAIN.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return {
    shopDomain: domain.includes(".") ? domain : `${domain}.myshopify.com`,
    token: e.SHOPIFY_ADMIN_TOKEN,
    apiVersion: e.SHOPIFY_API_VERSION,
  };
}

interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string }; path?: unknown }>;
  extensions?: { cost?: { requestedQueryCost: number; actualQueryCost?: number; throttleStatus: ThrottleStatus } };
}

/** Most recent throttle reading, used to pre-emptively slow down. */
let lastThrottle: ThrottleStatus | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until the cost bucket can absorb an expensive call. Shopify restores
 * points continuously, so the wait is computed from the restore rate rather
 * than being a fixed sleep.
 */
async function awaitBudget(estimatedCost: number) {
  if (!lastThrottle) return;
  const deficit = estimatedCost - lastThrottle.currentlyAvailable;
  if (deficit <= 0) return;

  const waitMs = Math.min(10_000, Math.ceil((deficit / Math.max(1, lastThrottle.restoreRate)) * 1000));
  log.debug("waiting for GraphQL cost budget", { deficit, waitMs });
  await sleep(waitMs);
}

export interface GraphQLOptions {
  /** Rough cost estimate used to pace requests before sending. */
  estimatedCost?: number;
  /** Label used in logs and errors. */
  operation: string;
  variables?: Record<string, unknown>;
  onRequest?: () => void;
}

/** Execute a GraphQL document against the Admin API. */
export async function shopifyGraphQL<T>(query: string, opts: GraphQLOptions): Promise<T> {
  const { shopDomain, token, apiVersion } = credentials();
  const url = `https://${shopDomain}/admin/api/${apiVersion}/graphql.json`;

  return withRetry(`shopify:${opts.operation}`, async () => {
    await acquireToken("shopify");
    await awaitBudget(opts.estimatedCost ?? 10);
    opts.onRequest?.();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45_000);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": token,
        },
        body: JSON.stringify({ query, variables: opts.variables ?? {} }),
        signal: controller.signal,
      });
    } catch (err) {
      const { message } = describeError(err);
      throw new ProviderError("Shopify", /abort/i.test(message) ? "request timed out" : message, {
        operation: opts.operation,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (response.status === 401 || response.status === 403) {
      throw new AuthError("Shopify", "the Admin API token was rejected — check its scopes");
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "2") * 1000;
      noteRateLimited("shopify", retryAfter);
      throw new RateLimitError("Shopify", retryAfter);
    }

    const text = await response.text();
    if (!response.ok) {
      throw new ProviderError("Shopify", `HTTP ${response.status}`, {
        operation: opts.operation,
        httpStatus: response.status,
        body: text.slice(0, 400),
      });
    }

    let payload: GraphQLResponse<T>;
    try {
      payload = JSON.parse(text) as GraphQLResponse<T>;
    } catch {
      throw new ProviderError("Shopify", "response was not valid JSON", { operation: opts.operation });
    }

    if (payload.extensions?.cost?.throttleStatus) {
      lastThrottle = payload.extensions.cost.throttleStatus;
    }

    if (payload.errors?.length) {
      const throttled = payload.errors.find((e) => e.extensions?.code === "THROTTLED");
      if (throttled) {
        // Cost-throttled: back off proportionally to the bucket's restore rate.
        const waitMs = lastThrottle
          ? Math.ceil((lastThrottle.maximumAvailable / 4 / Math.max(1, lastThrottle.restoreRate)) * 1000)
          : 2_000;
        noteRateLimited("shopify", waitMs);
        throw new RateLimitError("Shopify", waitMs);
      }
      throw new ProviderError("Shopify", payload.errors.map((e) => e.message).join("; "), {
        operation: opts.operation,
      });
    }

    if (!payload.data) {
      throw new ProviderError("Shopify", "response contained no data", { operation: opts.operation });
    }
    return payload.data;
  });
}

/**
 * Collect `userErrors` from a mutation payload.
 *
 * Shopify reports business-rule failures here with HTTP 200, so a mutation that
 * "succeeded" at the transport level may have changed nothing. Every mutation
 * in this client runs its payload through this check.
 */
export function assertNoUserErrors(
  operation: string,
  errors: Array<{ field?: string[] | null; message: string; code?: string | null }> | undefined | null,
): void {
  if (!errors || errors.length === 0) return;
  const detail = errors
    .map((e) => `${e.field?.join(".") ?? "input"}: ${e.message}${e.code ? ` (${e.code})` : ""}`)
    .join("; ");
  throw new ProviderError("Shopify", `${operation} rejected the input — ${detail}`, { operation, errors });
}

export function shopifyConfigured(): boolean {
  return isConfigured("shopify");
}

export function shopDomain(): string {
  return credentials().shopDomain;
}

/** Numeric portion of a Shopify GID. */
export function gidToNumericId(gid: string): string {
  const m = gid.match(/(\d+)$/);
  return m ? m[1] : gid;
}
