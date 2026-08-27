/**
 * Enum-like unions. SQLite has no native enum type, so these are stored as TEXT
 * and validated here — one definition shared by the database layer, the API
 * routes and the UI.
 */

export const PRODUCT_STATUSES = [
  "DISCOVERED",
  "ANALYZING",
  "PROMISING",
  "SHORTLISTED",
  "READY_TO_IMPORT",
  "IMPORTED",
  "CONNECTED_TO_CJ",
  "LIVE",
  "PAUSED",
  "LOSING_MOMENTUM",
  "OUT_OF_STOCK",
  "REJECTED",
] as const;

export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export function isProductStatus(v: string): v is ProductStatus {
  return (PRODUCT_STATUSES as readonly string[]).includes(v);
}

/**
 * Which statuses a product may move to next. The pipeline enforces this so a
 * product cannot, say, jump from DISCOVERED straight to LIVE without ever being
 * imported — which would leave a listing with no fulfilment mapping.
 */
export const STATUS_TRANSITIONS: Record<ProductStatus, ProductStatus[]> = {
  DISCOVERED: ["ANALYZING", "REJECTED"],
  ANALYZING: ["PROMISING", "REJECTED", "DISCOVERED"],
  PROMISING: ["SHORTLISTED", "REJECTED", "LOSING_MOMENTUM", "ANALYZING"],
  SHORTLISTED: ["READY_TO_IMPORT", "REJECTED", "LOSING_MOMENTUM", "PROMISING"],
  READY_TO_IMPORT: ["IMPORTED", "REJECTED", "SHORTLISTED"],
  IMPORTED: ["CONNECTED_TO_CJ", "PAUSED", "REJECTED"],
  CONNECTED_TO_CJ: ["LIVE", "PAUSED", "OUT_OF_STOCK"],
  LIVE: ["PAUSED", "OUT_OF_STOCK", "LOSING_MOMENTUM"],
  PAUSED: ["LIVE", "REJECTED", "OUT_OF_STOCK"],
  LOSING_MOMENTUM: ["PAUSED", "REJECTED", "LIVE", "PROMISING"],
  OUT_OF_STOCK: ["LIVE", "PAUSED", "REJECTED"],
  REJECTED: ["DISCOVERED"],
};

export function canTransition(from: ProductStatus, to: ProductStatus): boolean {
  if (from === to) return true;
  return STATUS_TRANSITIONS[from].includes(to);
}

/** Display metadata for status badges. */
export const STATUS_META: Record<
  ProductStatus,
  { label: string; tone: "neutral" | "info" | "good" | "warn" | "bad"; description: string }
> = {
  DISCOVERED: { label: "Discovered", tone: "neutral", description: "Found by a research run, not yet evaluated." },
  ANALYZING: { label: "Analyzing", tone: "info", description: "Signals are being gathered and scored." },
  PROMISING: { label: "Promising", tone: "good", description: "Scored above the opportunity threshold." },
  SHORTLISTED: { label: "Shortlisted", tone: "good", description: "Manually kept for a closer look." },
  READY_TO_IMPORT: { label: "Ready to import", tone: "good", description: "Listing content prepared and reviewed." },
  IMPORTED: { label: "Imported", tone: "info", description: "Created in Shopify, not yet linked to CJ." },
  CONNECTED_TO_CJ: { label: "Connected to CJ", tone: "good", description: "Variants mapped and fulfilment ready." },
  LIVE: { label: "Live", tone: "good", description: "Published and selling." },
  PAUSED: { label: "Paused", tone: "warn", description: "Temporarily withdrawn from sale." },
  LOSING_MOMENTUM: { label: "Losing momentum", tone: "warn", description: "Score has fallen materially since import." },
  OUT_OF_STOCK: { label: "Out of stock", tone: "bad", description: "Supplier stock exhausted; selling is blocked." },
  REJECTED: { label: "Rejected", tone: "bad", description: "Ruled out; excluded from research shelves." },
};

export const SIGNAL_KINDS = [
  "search_trend",
  "trend_growth",
  "social_interest",
  "category_momentum",
  "competition",
  "saturation",
  "reviews",
  "seasonality",
  "market_size",
] as const;

export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const RUN_STATUSES = ["RUNNING", "COMPLETED", "FAILED", "PARTIAL"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
