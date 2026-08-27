/**
 * CJdropshipping API 2.0 endpoint paths, in one place.
 *
 * Paths are centralised (and individually overridable via environment
 * variables) because CJ revises its API surface without versioning the base
 * path. When an endpoint moves, this file — or an env override — is the only
 * change required, and `npm run doctor` reports which paths currently answer.
 *
 * Reference: https://developers.cjdropshipping.com/en/api/introduction.html
 */

function override(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim().length > 0 ? v.trim() : fallback;
}

export const CJ_ENDPOINTS = {
  // --- Authentication -------------------------------------------------------
  getAccessToken: override("CJ_EP_GET_TOKEN", "/authentication/getAccessToken"),
  refreshAccessToken: override("CJ_EP_REFRESH_TOKEN", "/authentication/refreshAccessToken"),

  // --- Catalog --------------------------------------------------------------
  productList: override("CJ_EP_PRODUCT_LIST", "/product/list"),
  productDetail: override("CJ_EP_PRODUCT_DETAIL", "/product/query"),
  productVariants: override("CJ_EP_PRODUCT_VARIANTS", "/product/variant/query"),
  variantByVid: override("CJ_EP_VARIANT_BY_VID", "/product/variant/queryByVid"),
  categories: override("CJ_EP_CATEGORIES", "/product/getCategory"),
  productComments: override("CJ_EP_PRODUCT_COMMENTS", "/product/productComments"),

  // --- Inventory ------------------------------------------------------------
  stockByVid: override("CJ_EP_STOCK_BY_VID", "/product/stock/queryByVid"),

  // --- Logistics ------------------------------------------------------------
  freightCalculate: override("CJ_EP_FREIGHT", "/logistic/freightCalculate"),

  // --- Store / product connection ------------------------------------------
  // These bind a CJ product+variant to a platform (Shopify) product+variant so
  // CJ can fulfil orders that arrive on that listing.
  connectProduct: override("CJ_EP_CONNECT_PRODUCT", "/product/connect"),
  connectList: override("CJ_EP_CONNECT_LIST", "/product/connectList"),
  storeAuthList: override("CJ_EP_STORE_LIST", "/setting/get"),
} as const;

export type CjEndpointName = keyof typeof CJ_ENDPOINTS;

/**
 * CJ's own rate limits are strict and differ sharply per endpoint. The auth
 * endpoint in particular refuses repeat calls within a multi-minute window,
 * which is why tokens are persisted in the database rather than re-fetched.
 */
export const CJ_RATE_LIMIT = {
  requests: 1,
  intervalMs: 1_100, // ~1 request/second sustained, matching CJ's documented limit
  burst: 2,
} as const;

/** How long the auth endpoint refuses a repeat token request. */
export const CJ_AUTH_COOLDOWN_MS = 5 * 60 * 1000;

/** Cache TTLs, tuned so a daily research run is cheap but not stale. */
export const CJ_CACHE_TTL = {
  productList: 6 * 60 * 60 * 1000, // 6h — catalog listings move slowly
  productDetail: 12 * 60 * 60 * 1000, // 12h
  variants: 12 * 60 * 60 * 1000,
  categories: 7 * 24 * 60 * 60 * 1000, // 7d — effectively static
  comments: 24 * 60 * 60 * 1000,
  freight: 24 * 60 * 60 * 1000,
  /// Deliberately short: stock drives out-of-stock protection, so a stale
  /// reading here is the one that actually costs money.
  stock: 15 * 60 * 1000,
} as const;
