import { prisma } from "../db";
import { env, isConfigured } from "../env";
import { createLogger, describeError } from "../logger";
import { AuthError, IntegrationNotConfiguredError, ProviderError, RateLimitError } from "../errors";
import { cachedJson, configureRateLimit, noteRateLimited } from "../http";
import { CJ_AUTH_COOLDOWN_MS, CJ_CACHE_TTL, CJ_ENDPOINTS, CJ_RATE_LIMIT } from "./endpoints";
import {
  cjAuthData,
  cjComment,
  cjEnvelope,
  cjListData,
  cjProductDetail,
  cjStockEntry,
  cjFreightOption,
  cjVariantRaw,
  normaliseImages,
  parseAging,
  parsePriceRange,
  parseVariantOptions,
  type CjComment,
  type CjFreightOption,
  type CjStockEntry,
  type NormalisedProduct,
  type NormalisedVariant,
} from "./types";
import { z } from "zod";

const log = createLogger("cj");

configureRateLimit("cj", CJ_RATE_LIMIT);

/**
 * CJdropshipping API client.
 *
 * Two behaviours are worth calling out:
 *
 *  1. Tokens are persisted to the database. CJ refuses a second
 *     `getAccessToken` call within a five-minute window, so a token that only
 *     lived in process memory would lock the integration out after any restart
 *     or redeploy.
 *
 *  2. Nothing here ever fabricates a value. When CJ omits a field (cost,
 *     stock, freight), the corresponding property is left `undefined` and the
 *     scorer treats that component as unavailable.
 */

export interface CallStats {
  apiCalls: number;
  cacheHits: number;
}

function assertConfigured(): { email: string; apiKey: string; base: string } {
  const e = env();
  if (!e.CJ_EMAIL || !e.CJ_API_KEY) {
    throw new IntegrationNotConfiguredError("CJdropshipping", ["CJ_EMAIL", "CJ_API_KEY"]);
  }
  return { email: e.CJ_EMAIL, apiKey: e.CJ_API_KEY, base: e.CJ_API_BASE.replace(/\/$/, "") };
}

/** Account fingerprint, so a credential change invalidates the stored token. */
function accountRef(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * CJ issues API keys in more than one shape.
 *
 * A key copied from the newer "API Key & MCP Token" field arrives as a
 * composite — `<memberId>@api@<key>` — while the classic API-key field yields
 * the bare 32-character key. CJ's `getAccessToken` endpoint expects one
 * specific form, and which one is not discoverable without calling it.
 *
 * Rather than guess, this returns the credential forms to try in order. The
 * verbatim value is attempted first (it is what the operator was given), then
 * the extracted key portion. Whichever authenticates is persisted, so the
 * fallback costs at most one extra call on first use — and CJ's auth cooldown
 * means it will not be repeated on every request.
 */
export function apiKeyCandidates(apiKey: string): string[] {
  const raw = apiKey.trim();
  const forms = [raw];

  // "CJ1234567@api@abcdef..." → "abcdef..."
  const composite = raw.match(/^[^@\s]+@[^@\s]+@(.+)$/);
  if (composite && composite[1] && composite[1] !== raw) {
    forms.push(composite[1]);
  }

  return forms;
}

let inFlightAuth: Promise<string> | null = null;

/**
 * Return a valid access token, minting or refreshing one only when needed.
 * Concurrent callers share a single in-flight authentication.
 */
async function getAccessToken(force = false): Promise<string> {
  const { email, apiKey, base } = assertConfigured();
  const ref = accountRef(email);

  if (!force) {
    const stored = await prisma.providerToken.findUnique({ where: { id: "cj" } });
    if (stored && stored.accountRef === ref) {
      const expiry = stored.accessExpiresAt?.getTime() ?? 0;
      // Renew a little early rather than racing the expiry.
      if (expiry - Date.now() > 60_000) return stored.accessToken;

      const refreshValid = (stored.refreshExpiresAt?.getTime() ?? 0) - Date.now() > 60_000;
      if (stored.refreshToken && refreshValid) {
        try {
          return await refreshToken(base, stored.refreshToken, ref);
        } catch (err) {
          log.warn("token refresh failed, requesting a new token", describeError(err));
        }
      }

      // Guard CJ's auth cooldown: a fresh token request too soon is rejected
      // and can lock the integration out entirely.
      const since = Date.now() - stored.updatedAt.getTime();
      if (since < CJ_AUTH_COOLDOWN_MS && stored.accessToken) {
        log.warn("auth cooldown active, reusing existing token", {
          cooldownRemainingMs: CJ_AUTH_COOLDOWN_MS - since,
        });
        return stored.accessToken;
      }
    }
  }

  if (inFlightAuth) return inFlightAuth;

  inFlightAuth = (async () => {
    const candidates = apiKeyCandidates(apiKey);
    let lastError: unknown;

    for (const [index, candidate] of candidates.entries()) {
      log.info("requesting new CJ access token", {
        attempt: index + 1,
        of: candidates.length,
        form: index === 0 ? "as-supplied" : "extracted-from-composite",
      });

      try {
        const raw = await cachedJson<unknown>({
          provider: "cj",
          endpoint: "auth",
          url: `${base}${CJ_ENDPOINTS.getAccessToken}`,
          method: "POST",
          body: { email, password: candidate },
          cacheTtlMs: 0,
          // Auth failures are not worth hammering; CJ penalises repeats.
          retry: { attempts: 2, baseDelayMs: 2_000 },
        });

        const parsed = cjAuthData.safeParse(unwrap(raw, "auth"));
        if (!parsed.success) {
          throw new AuthError("CJdropshipping", "token response did not contain an access token");
        }

        await persistToken(parsed.data, ref);
        return parsed.data.accessToken;
      } catch (err) {
        lastError = err;
        // Only a rejected credential is worth retrying in another form; a
        // rate limit or network fault would fail identically either way.
        if (!(err instanceof AuthError) || index === candidates.length - 1) throw err;
        log.warn("CJ rejected that key form, trying the extracted key", {
          error: describeError(err).message,
        });
      }
    }

    throw lastError;
  })();

  try {
    return await inFlightAuth;
  } finally {
    inFlightAuth = null;
  }
}

async function refreshToken(base: string, refresh: string, ref: string): Promise<string> {
  const raw = await cachedJson<unknown>({
    provider: "cj",
    endpoint: "auth-refresh",
    url: `${base}${CJ_ENDPOINTS.refreshAccessToken}`,
    method: "POST",
    body: { refreshToken: refresh },
    cacheTtlMs: 0,
    retry: { attempts: 2, baseDelayMs: 1_000 },
  });

  const parsed = cjAuthData.safeParse(unwrap(raw, "auth-refresh"));
  if (!parsed.success) throw new AuthError("CJdropshipping", "refresh response was not usable");

  await persistToken(parsed.data, ref);
  return parsed.data.accessToken;
}

function parseDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  // CJ returns "2025-01-31T10:00:00+08:00" and "2025-01-31 10:00:00".
  const normalised = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(normalised);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

async function persistToken(data: z.infer<typeof cjAuthData>, ref: string) {
  const accessExpiresAt = parseDate(data.accessTokenExpiryDate);
  const refreshExpiresAt = parseDate(data.refreshTokenExpiryDate);
  const payload = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? null,
    // CJ tokens are long-lived; assume a conservative 12h when unstated.
    accessExpiresAt: accessExpiresAt ?? new Date(Date.now() + 12 * 60 * 60 * 1000),
    refreshExpiresAt: refreshExpiresAt ?? null,
    accountRef: ref,
  };
  await prisma.providerToken.upsert({
    where: { id: "cj" },
    create: { id: "cj", ...payload },
    update: payload,
  });
}

/**
 * Unwrap CJ's response envelope, converting its in-band error codes into the
 * shared error taxonomy. CJ returns HTTP 200 for most failures, so this is the
 * real error boundary for the integration.
 */
function unwrap(raw: unknown, endpoint: string): unknown {
  const envelope = cjEnvelope.safeParse(raw);
  if (!envelope.success) {
    throw new ProviderError("CJdropshipping", "unrecognised response envelope", { endpoint });
  }

  const { code, result, message, data } = envelope.data;
  const ok = result === true || code === 200;

  if (!ok) {
    const text = message ?? "request failed";
    if (code === 401 || /token|unauthor|not login/i.test(text)) {
      throw new AuthError("CJdropshipping", text);
    }
    if (code === 429 || /frequen|too many|limit/i.test(text)) {
      noteRateLimited("cj", 60_000);
      throw new RateLimitError("CJdropshipping", 60_000);
    }
    throw new ProviderError("CJdropshipping", text, { endpoint, code });
  }
  return data ?? null;
}

interface RequestOptions {
  endpoint: string;
  path: string;
  method?: "GET" | "POST";
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  cacheTtlMs?: number;
  stats?: CallStats;
}

/** Authenticated CJ request with one automatic re-auth on token rejection. */
async function request(opts: RequestOptions, retriedAfterAuth = false): Promise<unknown> {
  const { base } = assertConfigured();
  const token = await getAccessToken();

  const url = new URL(`${base}${opts.path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }

  try {
    const raw = await cachedJson<unknown>({
      provider: "cj",
      endpoint: opts.endpoint,
      url: url.toString(),
      method: opts.method ?? "GET",
      headers: { "CJ-Access-Token": token },
      body: opts.body,
      cacheTtlMs: opts.cacheTtlMs ?? 0,
      // The token must not be part of the cache key, or every re-auth would
      // discard an otherwise valid cache.
      cacheParams: { path: opts.path, query: opts.query, body: opts.body },
      onCacheHit: () => opts.stats && opts.stats.cacheHits++,
      onRequest: () => opts.stats && opts.stats.apiCalls++,
    });
    return unwrap(raw, opts.endpoint);
  } catch (err) {
    if (err instanceof AuthError && !retriedAfterAuth) {
      log.warn("CJ rejected the stored token; re-authenticating", { endpoint: opts.endpoint });
      await getAccessToken(true);
      return request(opts, true);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface SearchParams {
  keyword?: string;
  categoryId?: string;
  page?: number;
  pageSize?: number;
  /** CJ warehouse country filter, e.g. "US" for faster domestic shipping. */
  countryCode?: string;
  minPrice?: number;
  maxPrice?: number;
}

export interface SearchResult {
  items: Array<{
    cjProductId: string;
    name: string;
    sku?: string;
    image?: string;
    sellPriceMin?: number;
    sellPriceMax?: number;
    categoryId?: string;
    categoryName?: string;
    weightGrams?: number;
    listedNum?: number;
    supplierName?: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
}

export const cj = {
  isConfigured(): boolean {
    return isConfigured("cj");
  },

  /** Verify credentials by minting a token. Used by the setup screen. */
  async verifyCredentials(): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      await getAccessToken();
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: describeError(err).message };
    }
  },

  async searchProducts(params: SearchParams, stats?: CallStats): Promise<SearchResult> {
    const data = await request({
      endpoint: "product/list",
      path: CJ_ENDPOINTS.productList,
      query: {
        pageNum: params.page ?? 1,
        pageSize: Math.min(params.pageSize ?? 20, 200),
        productNameEn: params.keyword,
        categoryId: params.categoryId,
        countryCode: params.countryCode,
      },
      cacheTtlMs: CJ_CACHE_TTL.productList,
      stats,
    });

    const parsed = cjListData.safeParse(data);
    if (!parsed.success) {
      throw new ProviderError("CJdropshipping", "product list response was not usable", {
        endpoint: "product/list",
      });
    }

    let items = parsed.data.items.map((item) => {
      const range = parsePriceRange(item.sellPrice);
      return {
        cjProductId: item.pid,
        name: item.productNameEn ?? item.productName ?? "Untitled product",
        sku: item.productSku ?? undefined,
        image: item.productImage ?? undefined,
        sellPriceMin: range.min,
        sellPriceMax: range.max,
        categoryId: item.categoryId ?? undefined,
        categoryName: item.categoryName ?? undefined,
        weightGrams: item.productWeight,
        listedNum: item.listedNum,
        supplierName: item.supplierName ?? undefined,
      };
    });

    // CJ's list endpoint has no price filter, so narrow client-side. Products
    // with no quoted price are kept — absence is not a reason to exclude.
    if (params.minPrice !== undefined || params.maxPrice !== undefined) {
      items = items.filter((i) => {
        if (i.sellPriceMin === undefined) return true;
        if (params.minPrice !== undefined && i.sellPriceMin < params.minPrice) return false;
        if (params.maxPrice !== undefined && i.sellPriceMin > params.maxPrice) return false;
        return true;
      });
    }

    return { items, total: parsed.data.total, page: parsed.data.pageNum, pageSize: parsed.data.pageSize };
  },

  /** Full product detail, including variants where CJ inlines them. */
  async getProduct(cjProductId: string, stats?: CallStats): Promise<NormalisedProduct> {
    const data = await request({
      endpoint: "product/query",
      path: CJ_ENDPOINTS.productDetail,
      query: { pid: cjProductId },
      cacheTtlMs: CJ_CACHE_TTL.productDetail,
      stats,
    });

    // CJ sometimes wraps detail in a single-element array.
    const candidate = Array.isArray(data) ? data[0] : data;
    const parsed = cjProductDetail.safeParse(candidate);
    if (!parsed.success) {
      throw new ProviderError("CJdropshipping", "product detail response was not usable", {
        endpoint: "product/query",
        cjProductId,
      });
    }

    const d = parsed.data;
    const range = parsePriceRange(d.sellPrice);

    let variants: NormalisedVariant[] = (d.variants ?? []).map(toNormalisedVariant);
    if (variants.length === 0) {
      // Not every detail payload inlines variants; fetch them separately.
      try {
        variants = await this.getVariants(cjProductId, stats);
      } catch (err) {
        log.warn("variant lookup failed", { cjProductId, error: describeError(err).message });
      }
    }

    const images = normaliseImages(d.productImageSet);
    if (d.productImage && !images.includes(d.productImage)) images.unshift(d.productImage);

    const material = Array.isArray(d.materialNameEn) ? d.materialNameEn.join(", ") : d.materialNameEn ?? undefined;

    return {
      cjProductId: d.pid,
      name: d.productNameEn ?? d.productName ?? "Untitled product",
      nameEn: d.productNameEn ?? undefined,
      sku: d.productSku ?? undefined,
      description: d.description ?? undefined,
      categoryId: d.categoryId ?? undefined,
      categoryName: d.categoryName ?? undefined,
      supplierName: d.supplierName ?? undefined,
      supplierId: d.supplierId ?? undefined,
      sellPriceMin: range.min,
      sellPriceMax: range.max,
      weightGrams: d.productWeight,
      packWeight: d.packWeight,
      material: material ?? undefined,
      listedNum: d.listedNum,
      images,
      variants,
      raw: candidate,
    };
  },

  async getVariants(cjProductId: string, stats?: CallStats): Promise<NormalisedVariant[]> {
    const data = await request({
      endpoint: "product/variant/query",
      path: CJ_ENDPOINTS.productVariants,
      query: { pid: cjProductId },
      cacheTtlMs: CJ_CACHE_TTL.variants,
      stats,
    });

    const list = Array.isArray(data) ? data : [];
    const parsed = z.array(cjVariantRaw).safeParse(list);
    if (!parsed.success) return [];
    return parsed.data.map(toNormalisedVariant);
  },

  /**
   * Sellable quantity per variant, summed across CJ warehouses.
   *
   * Returns `undefined` for a variant CJ did not report on — distinct from `0`,
   * which means CJ actively reported no stock. Out-of-stock protection depends
   * on that distinction, so it is preserved rather than collapsed.
   */
  async getInventory(cjVariantIds: string[], stats?: CallStats): Promise<Map<string, number | undefined>> {
    const result = new Map<string, number | undefined>();

    for (const vid of cjVariantIds) {
      try {
        const data = await request({
          endpoint: "product/stock/queryByVid",
          path: CJ_ENDPOINTS.stockByVid,
          query: { vid },
          cacheTtlMs: CJ_CACHE_TTL.stock,
          stats,
        });

        const entries = z.array(cjStockEntry).safeParse(Array.isArray(data) ? data : [data]);
        if (!entries.success) {
          result.set(vid, undefined);
          continue;
        }

        const total = entries.data.reduce((sum: number, e: CjStockEntry) => {
          // Prefer CJ's own warehouse count; factory stock is not immediately shippable.
          const qty = e.cjInventoryNum ?? e.storageNum ?? 0;
          return sum + qty;
        }, 0);
        result.set(vid, total);
      } catch (err) {
        // A stock lookup failure must not be read as "out of stock" — that
        // would wrongly pull a healthy product from sale.
        log.warn("inventory lookup failed", { vid, error: describeError(err).message });
        result.set(vid, undefined);
      }
    }
    return result;
  },

  /** Freight options to a destination. Empty array means CJ quoted nothing. */
  async getFreight(
    args: { cjVariantId: string; quantity?: number; destCountryCode: string; startCountryCode?: string },
    stats?: CallStats,
  ): Promise<Array<{ logisticName?: string; price?: number; minDays?: number; maxDays?: number }>> {
    const data = await request({
      endpoint: "logistic/freightCalculate",
      path: CJ_ENDPOINTS.freightCalculate,
      method: "POST",
      body: {
        startCountryCode: args.startCountryCode ?? "CN",
        endCountryCode: args.destCountryCode,
        products: [{ quantity: args.quantity ?? 1, vid: args.cjVariantId }],
      },
      cacheTtlMs: CJ_CACHE_TTL.freight,
      stats,
    });

    const parsed = z.array(cjFreightOption).safeParse(Array.isArray(data) ? data : []);
    if (!parsed.success) return [];

    return parsed.data
      .map((o: CjFreightOption) => {
        const aging = parseAging(o.logisticAging);
        return {
          logisticName: o.logisticName ?? undefined,
          price: o.logisticPrice,
          minDays: aging.minDays,
          maxDays: aging.maxDays,
        };
      })
      .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  },

  /** Product reviews, where CJ exposes them. */
  async getReviews(
    cjProductId: string,
    stats?: CallStats,
  ): Promise<{ count: number; averageScore?: number; samples: string[] }> {
    const data = await request({
      endpoint: "product/productComments",
      path: CJ_ENDPOINTS.productComments,
      query: { pid: cjProductId, pageNum: 1, pageSize: 50 },
      cacheTtlMs: CJ_CACHE_TTL.comments,
      stats,
    });

    const list = Array.isArray(data) ? data : ((data as { list?: unknown })?.list ?? []);
    const parsed = z.array(cjComment).safeParse(list);
    if (!parsed.success || parsed.data.length === 0) return { count: 0, samples: [] };

    const scores = parsed.data.map((c: CjComment) => c.score).filter((s): s is number => typeof s === "number");
    return {
      count: parsed.data.length,
      averageScore: scores.length ? scores.reduce((a: number, b: number) => a + b, 0) / scores.length : undefined,
      samples: parsed.data
        .map((c: CjComment) => c.comment)
        .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        .slice(0, 10),
    };
  },

  async getCategories(stats?: CallStats): Promise<unknown> {
    return request({
      endpoint: "product/getCategory",
      path: CJ_ENDPOINTS.categories,
      cacheTtlMs: CJ_CACHE_TTL.categories,
      stats,
    });
  },

  /**
   * Bind a CJ product/variant to a platform product/variant so CJ can fulfil
   * orders placed against the Shopify listing.
   *
   * The local `VariantMapping` rows are written by the caller *before* this
   * runs and are kept even if CJ rejects the call: losing the mapping would
   * make an order unfulfillable, whereas a failed connection can be retried.
   */
  async connectProduct(
    args: {
      cjProductId: string;
      shopifyProductId: string;
      shopDomain: string;
      variantPairs: Array<{ cjVariantId: string; shopifyVariantId: string; sku: string }>;
    },
    stats?: CallStats,
  ): Promise<{ connected: boolean; connectionId?: string; message?: string }> {
    const data = await request({
      endpoint: "product/connect",
      path: CJ_ENDPOINTS.connectProduct,
      method: "POST",
      body: {
        pid: args.cjProductId,
        platform: "shopify",
        storeName: args.shopDomain,
        platformProductId: numericIdFromGid(args.shopifyProductId),
        variants: args.variantPairs.map((p) => ({
          vid: p.cjVariantId,
          platformVariantId: numericIdFromGid(p.shopifyVariantId),
          sku: p.sku,
        })),
      },
      cacheTtlMs: 0,
      stats,
    });

    const shape = z
      .object({ connectId: z.string().nullish(), id: z.string().nullish(), success: z.boolean().nullish() })
      .passthrough()
      .safeParse(data ?? {});

    return {
      connected: true,
      connectionId: shape.success ? (shape.data.connectId ?? shape.data.id ?? undefined) : undefined,
    };
  },
};

function toNormalisedVariant(v: z.infer<typeof cjVariantRaw>): NormalisedVariant {
  return {
    cjVariantId: v.vid,
    sku: v.variantSku ?? undefined,
    name: v.variantNameEn ?? v.variantName ?? undefined,
    options: parseVariantOptions(v),
    cost: v.variantSellPrice,
    weightGrams: v.variantWeight,
    imageUrl: v.variantImage ?? undefined,
  };
}

/** CJ expects Shopify's numeric id, not the GID form. */
export function numericIdFromGid(gid: string): string {
  const match = gid.match(/(\d+)(?:\?.*)?$/);
  return match ? match[1] : gid;
}
