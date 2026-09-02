import type { ListingContent } from "../ai/analyst";

/**
 * Listing content built from supplier data alone, with no AI involved.
 *
 * This is the path when no Anthropic key is configured, and it is held to the
 * same rule as everything else: **it states only what CJ actually told us.**
 *
 * That means it can do a fair amount — clean up a keyword-stuffed title, list
 * the real material and weight, describe the real variant options, derive tags
 * from real attributes — and it deliberately stops short of benefits and FAQ
 * entries, because those require judgement about the product rather than
 * restatement of its data. An empty benefits list is the honest output; an
 * invented one would be worse than nothing on a live storefront.
 */

/**
 * Marketing noise that appears in supplier titles and carries no information.
 *
 * These come from CJ/AliExpress-style listings written for search rather than
 * for shoppers: "2024 New Hot Sale Portable Mini USB Blender Cup For Home
 * Travel Fruit Wholesale Dropshipping".
 */
const TITLE_NOISE = new Set([
  "new", "hot", "sale", "sales", "best", "top", "cheap", "cheapest", "quality", "high",
  "wholesale", "dropshipping", "dropship", "drop", "shipping", "free", "factory", "direct",
  "custom", "logo", "oem", "odm", "promotional", "promotion", "discount", "amazon", "ebay",
  "fashion", "fashionable", "trendy", "popular", "hotsale", "hots", "supplier", "wholesales",
  "pcs", "pc", "lot", "lots", "piece", "pieces", "set", "sets", "pack", "packs",
  "arrival", "arrivals", "style", "styles", "item", "items", "product", "products", "goods",
]);

/** Words that are fine mid-title but meaningless as a trailing fragment. */
const TRAILING_FILLER = new Set(["for", "with", "and", "the", "a", "an", "of", "in", "on", "to", "by"]);

const ACRONYMS = new Set(["usb", "led", "abs", "pvc", "tpu", "bpa", "hd", "uv", "ip", "3d", "rgb", "pu"]);

/**
 * Turn a supplier title into something a storefront can show.
 *
 * Conservative by design: it removes noise and fixes casing, but never adds a
 * word. If stripping leaves too little behind, the original is kept — a clumsy
 * real title beats an over-trimmed one that no longer names the product.
 */
export function cleanSupplierTitle(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "Untitled product";

  const words = collapsed
    // Drop bracketed asides, which are almost always seller notes.
    .replace(/[[(（【][^\])）】]*[\])）】]/g, " ")
    .replace(/[|/\\]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  const kept: string[] = [];
  const seen = new Set<string>();

  for (const word of words) {
    const bare = word.toLowerCase().replace(/[^a-z0-9.+-]/g, "");
    if (!bare) continue;
    if (TITLE_NOISE.has(bare)) continue;
    // Years like 2024/2025 date a listing for no benefit.
    if (/^(19|20)\d{2}$/.test(bare)) continue;
    // Collapse the repetition keyword-stuffing produces, keeping measurements.
    if (seen.has(bare) && !/\d/.test(bare)) continue;

    seen.add(bare);
    kept.push(word);
  }

  // Drop trailing filler left behind by removals ("... Cup For").
  while (kept.length > 0 && TRAILING_FILLER.has(kept[kept.length - 1].toLowerCase())) {
    kept.pop();
  }

  // Too aggressive a trim means we no longer describe the product.
  if (kept.length < 2) return titleCase(collapsed).slice(0, 120);

  return titleCase(kept.join(" ")).slice(0, 120);
}

function titleCase(text: string): string {
  return text
    .toLowerCase()
    .split(" ")
    .map((word) => {
      const bare = word.replace(/[^a-z0-9]/g, "");
      if (ACRONYMS.has(bare)) return word.toUpperCase();
      // Leave measurements alone: "500ml", "5m", "3.5mm".
      if (/\d/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/** Strip supplier HTML down to readable prose. */
export function cleanDescription(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|tr)>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export interface FallbackInput {
  name: string;
  description?: string | null;
  category?: string | null;
  material?: string | null;
  weightGrams?: number | null;
  sku?: string | null;
  variants: Array<{ name?: string | null; options: Record<string, string> }>;
}

/** Collect the distinct values CJ reported for each option axis. */
function optionAxes(variants: FallbackInput["variants"]): Map<string, string[]> {
  const axes = new Map<string, Set<string>>();
  for (const variant of variants) {
    for (const [name, value] of Object.entries(variant.options ?? {})) {
      if (!value) continue;
      if (!axes.has(name)) axes.set(name, new Set());
      axes.get(name)!.add(value);
    }
  }
  return new Map([...axes.entries()].map(([k, v]) => [k, [...v]]));
}

export function buildFallbackContent(input: FallbackInput): ListingContent {
  const title = cleanSupplierTitle(input.name);
  const description = cleanDescription(input.description);
  const axes = optionAxes(input.variants);

  // --- Specifications: only fields CJ actually reported -------------------
  const specifications: Array<{ label: string; value: string }> = [];
  if (input.material) specifications.push({ label: "Material", value: input.material });
  if (input.weightGrams && input.weightGrams > 0) {
    specifications.push({
      label: "Weight",
      value: input.weightGrams >= 1000 ? `${(input.weightGrams / 1000).toFixed(2)} kg` : `${Math.round(input.weightGrams)} g`,
    });
  }
  for (const [name, values] of axes) {
    // A generic positional label carries no information; skip it.
    if (/^option( \d+)?$/i.test(name)) continue;
    specifications.push({ label: name, value: values.join(", ") });
  }

  // --- Features: restatements of real variant data ------------------------
  const features: string[] = [];
  for (const [name, values] of axes) {
    if (values.length > 1 && !/^option( \d+)?$/i.test(name)) {
      features.push(`Available in ${values.length} ${name.toLowerCase()} options: ${values.join(", ")}`);
    }
  }
  if (input.material) features.push(`Made from ${input.material.toLowerCase()}`);

  // --- Tags: category plus real option values -----------------------------
  const tags = new Set<string>();
  if (input.category) tags.add(input.category.toLowerCase());
  for (const values of axes.values()) {
    for (const value of values.slice(0, 4)) tags.add(value.toLowerCase());
  }
  for (const word of title.toLowerCase().split(" ")) {
    if (word.length > 3 && !/\d/.test(word)) tags.add(word);
    if (tags.size >= 12) break;
  }

  const hook = description
    ? description.slice(0, 400)
    : `${title}${input.category ? ` from our ${input.category.toLowerCase()} range` : ""}.`;

  return {
    title,
    hook,
    // Benefits and FAQ need judgement about the product, not restatement of
    // its data. Without a model they stay empty rather than invented.
    benefits: [],
    features,
    specifications,
    faq: [],
    seoTitle: title.slice(0, 70),
    seoDescription: (description || title).slice(0, 160),
    tags: [...tags].slice(0, 12),
    productType: input.category ?? "General",
    collectionSuggestion: input.category ?? "New Arrivals",
    imagePrompts: [],
  };
}
