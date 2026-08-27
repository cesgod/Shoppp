import { z } from "zod";

/**
 * Runtime schemas for CJ API responses.
 *
 * CJ's JSON is loosely typed — numbers arrive as strings, optional fields
 * appear and disappear between endpoints, and list shapes vary. Everything is
 * parsed through Zod at the boundary so the rest of the system works with
 * predictable types, and so a shape change surfaces as a clear parse error
 * rather than a downstream `undefined`.
 */

/** CJ quotes money and weights as strings often enough to require coercion. */
const numeric = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => {
    if (v === null || v === undefined || v === "") return undefined;
    const n = typeof v === "number" ? v : Number(v.replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(n) ? n : undefined;
  });

const int = numeric.transform((v) => (v === undefined ? undefined : Math.trunc(v)));

/** CJ price ranges arrive as "8.50-12.30" or a bare number. */
export function parsePriceRange(value: unknown): { min?: number; max?: number } {
  if (typeof value === "number" && Number.isFinite(value)) return { min: value, max: value };
  if (typeof value !== "string" || value.trim() === "") return {};

  const parts = value.split(/\s*[-~]\s*/).map((p) => Number(p.replace(/[^0-9.]/g, "")));
  const valid = parts.filter((n) => Number.isFinite(n));
  if (valid.length === 0) return {};
  return { min: Math.min(...valid), max: Math.max(...valid) };
}

/** Envelope wrapping every CJ response. */
export const cjEnvelope = z.object({
  code: z.number().optional(),
  result: z.boolean().optional(),
  message: z.string().nullish(),
  data: z.unknown().nullish(),
  requestId: z.string().nullish(),
});

export type CjEnvelope = z.infer<typeof cjEnvelope>;

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

export const cjAuthData = z.object({
  accessToken: z.string(),
  accessTokenExpiryDate: z.string().nullish(),
  refreshToken: z.string().nullish(),
  refreshTokenExpiryDate: z.string().nullish(),
});

export type CjAuthData = z.infer<typeof cjAuthData>;

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const cjListItem = z
  .object({
    pid: z.string(),
    productName: z.string().nullish(),
    productNameEn: z.string().nullish(),
    productSku: z.string().nullish(),
    productImage: z.string().nullish(),
    // Price range, e.g. "5.32-7.20".
    sellPrice: z.unknown().nullish(),
    categoryId: z.string().nullish(),
    categoryName: z.string().nullish(),
    productWeight: numeric,
    productType: z.string().nullish(),
    listedNum: int,
    supplierName: z.string().nullish(),
    supplierId: z.string().nullish(),
    createTime: z.string().nullish(),
  })
  .passthrough();

export type CjListItem = z.infer<typeof cjListItem>;

/** CJ returns paged lists under varying key names depending on endpoint. */
export const cjListData = z
  .object({
    pageNum: int,
    pageSize: int,
    total: int,
    list: z.array(cjListItem).nullish(),
    content: z.array(cjListItem).nullish(),
  })
  .passthrough()
  .transform((d) => ({
    pageNum: d.pageNum ?? 1,
    pageSize: d.pageSize ?? 0,
    total: d.total ?? 0,
    items: d.list ?? d.content ?? [],
  }));

export const cjVariantRaw = z
  .object({
    vid: z.string(),
    pid: z.string().nullish(),
    variantName: z.string().nullish(),
    variantNameEn: z.string().nullish(),
    variantSku: z.string().nullish(),
    variantImage: z.string().nullish(),
    variantSellPrice: numeric,
    variantWeight: numeric,
    variantKey: z.string().nullish(), // e.g. "Black-XL"
    variantProperty: z.string().nullish(),
    variantStandard: z.string().nullish(),
  })
  .passthrough();

export type CjVariantRaw = z.infer<typeof cjVariantRaw>;

export const cjProductDetail = z
  .object({
    pid: z.string(),
    productName: z.string().nullish(),
    productNameEn: z.string().nullish(),
    productSku: z.string().nullish(),
    productImage: z.string().nullish(),
    productImageSet: z.union([z.array(z.string()), z.string()]).nullish(),
    description: z.string().nullish(),
    categoryId: z.string().nullish(),
    categoryName: z.string().nullish(),
    sellPrice: z.unknown().nullish(),
    productWeight: numeric,
    packWeight: numeric,
    materialNameEn: z.union([z.array(z.string()), z.string()]).nullish(),
    supplierName: z.string().nullish(),
    supplierId: z.string().nullish(),
    listedNum: int,
    addMarkStatus: z.union([z.string(), z.number()]).nullish(),
    variants: z.array(cjVariantRaw).nullish(),
    sourceFrom: z.union([z.string(), z.number()]).nullish(),
  })
  .passthrough();

export type CjProductDetail = z.infer<typeof cjProductDetail>;

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

export const cjStockEntry = z
  .object({
    vid: z.string().nullish(),
    areaEn: z.string().nullish(),
    countryCode: z.string().nullish(),
    storageNum: int,
    cjInventoryNum: int,
    factoryInventoryNum: int,
  })
  .passthrough();

export type CjStockEntry = z.infer<typeof cjStockEntry>;

// ---------------------------------------------------------------------------
// Logistics
// ---------------------------------------------------------------------------

export const cjFreightOption = z
  .object({
    logisticName: z.string().nullish(),
    logisticPrice: numeric,
    logisticAging: z.string().nullish(), // e.g. "7-12" days
    logisticWeight: numeric,
  })
  .passthrough();

export type CjFreightOption = z.infer<typeof cjFreightOption>;

/** Parse CJ's "7-12" delivery-window strings into day bounds. */
export function parseAging(value: string | null | undefined): { minDays?: number; maxDays?: number } {
  if (!value) return {};
  const nums = value.match(/\d+/g);
  if (!nums || nums.length === 0) return {};
  const parsed = nums.map(Number);
  return { minDays: Math.min(...parsed), maxDays: Math.max(...parsed) };
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export const cjComment = z
  .object({
    commentId: z.string().nullish(),
    comment: z.string().nullish(),
    score: numeric,
    commentDate: z.string().nullish(),
    commentUser: z.string().nullish(),
  })
  .passthrough();

export type CjComment = z.infer<typeof cjComment>;

// ---------------------------------------------------------------------------
// Normalised shapes used by the rest of the system
// ---------------------------------------------------------------------------

export interface NormalisedVariant {
  cjVariantId: string;
  sku?: string;
  name?: string;
  options: Record<string, string>;
  cost?: number;
  weightGrams?: number;
  imageUrl?: string;
}

export interface NormalisedProduct {
  cjProductId: string;
  name: string;
  nameEn?: string;
  sku?: string;
  description?: string;
  categoryId?: string;
  categoryName?: string;
  supplierName?: string;
  supplierId?: string;
  sellPriceMin?: number;
  sellPriceMax?: number;
  weightGrams?: number;
  packWeight?: number;
  material?: string;
  listedNum?: number;
  images: string[];
  variants: NormalisedVariant[];
  raw: unknown;
}

/** Split CJ's "Black-XL" / "Color:Black,Size:XL" option encodings. */
export function parseVariantOptions(v: CjVariantRaw): Record<string, string> {
  const options: Record<string, string> = {};

  // Preferred: an explicit "key:value" property string.
  if (v.variantProperty) {
    try {
      const parsed = JSON.parse(v.variantProperty);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof val === "string" || typeof val === "number") options[k] = String(val);
        }
        if (Object.keys(options).length > 0) return options;
      }
    } catch {
      // Not JSON; fall through to the delimiter forms below.
    }
  }

  // Fallback: hyphen-delimited key, positionally named.
  const key = v.variantKey ?? v.variantStandard;
  if (key) {
    const parts = key.split("-").map((p) => p.trim()).filter(Boolean);
    parts.forEach((part, i) => {
      options[i === 0 ? "Option" : `Option ${i + 1}`] = part;
    });
  }
  return options;
}

export function normaliseImages(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.length > 0);
  if (typeof value === "string" && value.trim()) {
    // CJ sends either a JSON-encoded array or a comma-separated list.
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
    } catch {
      // Not JSON — treat as delimited.
    }
    return value.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}
