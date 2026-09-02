import { prisma, parseJson, toJson } from "../db";
import { cj } from "../cj/client";
import { shopifyProducts, type ShopifyVariantInput } from "../shopify/products";
import { shopifyInventory } from "../shopify/inventory";
import { shopifyCollections } from "../shopify/collections";
import { shopifyConfigured, shopDomain } from "../shopify/client";
import { generateListing, aiConfigured, renderDescriptionHtml, type ListingContent, type ResearchAnalysis } from "../ai/analyst";
import { getAssumptions } from "../settings";
import { createLogger, describeError } from "../logger";
import { IntegrationNotConfiguredError, NotFoundError, PipelineError } from "../errors";
import { recordEvent, setStatus } from "./lifecycle";
import { suggestPrice } from "../economics/calculator";

const log = createLogger("pipeline:import");

/**
 * Import pipeline: research record → live, fulfillable Shopify listing.
 *
 * Ordering here is deliberate and load-bearing:
 *
 *   1. Generate listing content.
 *   2. Create the Shopify product as a DRAFT.
 *   3. Write the variant mapping locally.
 *   4. Ask CJ to bind its variants to the Shopify variants.
 *   5. Sync stock.
 *   6. Only then may the product be published.
 *
 * Step 3 precedes step 4 because the local mapping is what makes an order
 * fulfillable at all. If CJ's binding call fails we still know which supplier
 * variant backs which Shopify variant, and the connection can be retried. The
 * reverse order risks a live listing with no recoverable link to its supplier.
 *
 * The product stays a DRAFT throughout, so nothing can be sold before its
 * fulfilment path exists.
 */

export interface ImportOptions {
  productId: string;
  /** Publish immediately once the CJ connection and stock sync succeed. */
  publish?: boolean;
  /** Override the computed retail price. */
  priceOverride?: number;
  /** Add to this collection; defaults to the AI's suggestion. */
  collectionTitle?: string;
  /** Reuse stored listing content instead of regenerating it. */
  reuseContent?: boolean;
}

export interface ImportStepResult {
  step: string;
  status: "ok" | "skipped" | "failed";
  detail: string;
}

export interface ImportResult {
  productId: string;
  shopifyProductId?: string;
  handle?: string;
  adminUrl?: string;
  variantsCreated: number;
  variantsMapped: number;
  cjConnected: boolean;
  published: boolean;
  steps: ImportStepResult[];
}

export async function importToShopify(options: ImportOptions): Promise<ImportResult> {
  if (!shopifyConfigured()) {
    throw new IntegrationNotConfiguredError("Shopify Admin API", ["SHOPIFY_SHOP_DOMAIN", "SHOPIFY_ADMIN_TOKEN"]);
  }

  const steps: ImportStepResult[] = [];
  const record = (step: string, status: ImportStepResult["status"], detail: string) => {
    steps.push({ step, status, detail });
    log.info("import step", { step, status });
  };

  const product = await prisma.product.findUnique({
    where: { id: options.productId },
    include: {
      cjProduct: { include: { variants: true } },
      shopifyProduct: true,
      analyses: { where: { kind: "research" }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  if (!product) throw new NotFoundError("Product");
  if (product.shopifyProduct) {
    throw new PipelineError("import", "This product has already been imported into Shopify.", {
      shopifyProductId: product.shopifyProduct.shopifyProductId,
    });
  }
  if (!product.cjProduct) {
    throw new PipelineError("import", "This product has no linked CJ record, so it cannot be fulfilled.");
  }

  const cjProduct = product.cjProduct;
  const variants = cjProduct.variants;
  if (variants.length === 0) {
    throw new PipelineError("import", "The CJ product has no variants to import.");
  }

  const assumptions = await getAssumptions();
  const analysis = product.analyses[0]
    ? parseJson<ResearchAnalysis | null>(product.analyses[0].contentJson, null)
    : null;

  await setStatus(options.productId, "READY_TO_IMPORT", "Preparing the Shopify listing.", true);

  // --- 1. Listing content ---------------------------------------------------
  const images = parseJson<string[]>(cjProduct.imagesJson, []);
  let content: ListingContent | null = null;

  const stored = options.reuseContent
    ? await prisma.aiAnalysis.findFirst({
        where: { productId: options.productId, kind: "listing" },
        orderBy: { createdAt: "desc" },
      })
    : null;

  if (stored) {
    content = parseJson<ListingContent | null>(stored.contentJson, null);
    record("Listing content", "ok", "Reused previously generated content.");
  } else if (aiConfigured()) {
    try {
      const generated = await generateListing(
        {
          title: cjProduct.name,
          category: cjProduct.categoryName ?? undefined,
          description: cjProduct.description ?? undefined,
          unitCost: product.unitCost ?? undefined,
          recommendedPrice: product.recommendedPrice ?? undefined,
          netMarginPercent: product.estimatedMargin ?? undefined,
          shippingCost: product.shippingCost ?? undefined,
          weightGrams: cjProduct.weightGrams ?? undefined,
          material: cjProduct.material ?? undefined,
          variantSummary: variants.map((v) => v.variantName).filter(Boolean).join(", ") || undefined,
        },
        analysis ?? undefined,
      );
      content = generated.content;

      await prisma.aiAnalysis.create({
        data: {
          productId: options.productId,
          kind: "listing",
          model: generated.model,
          promptHash: generated.promptHash,
          contentJson: toJson(generated.content),
          inputTokens: generated.inputTokens,
          outputTokens: generated.outputTokens,
          cachedInputTokens: generated.cachedInputTokens,
          estimatedCostUsd: generated.estimatedCostUsd,
        },
      });
      record("Listing content", "ok", "Generated brand copy, SEO fields and FAQ.");
    } catch (err) {
      record("Listing content", "failed", `AI generation failed: ${describeError(err).message}`);
    }
  } else {
    record("Listing content", "skipped", "No AI key configured — using supplier text as a fallback.");
  }

  // Fall back to lightly cleaned supplier data. This is deliberately plain:
  // better an honest, sparse listing than invented specifications.
  const fallback = buildFallbackContent(cjProduct.name, cjProduct.description, cjProduct.categoryName);
  const listing = content ?? fallback;

  // --- 2. Pricing -----------------------------------------------------------
  const shippingNote = buildShippingNote(product.shippingCost, assumptions.destinationCountry);

  const variantInputs: ShopifyVariantInput[] = variants.map((variant) => {
    const cost = variant.cost ?? product.unitCost ?? 0;
    const landed = cost + (product.shippingCost ?? 0);
    const price =
      options.priceOverride ??
      (product.recommendedPrice && variants.length === 1
        ? product.recommendedPrice
        : suggestPrice(landed, assumptions.targetMarkup));

    return {
      options: parseJson<Record<string, string>>(variant.optionsJson, {}),
      price,
      sku: variant.variantSku || `CJ-${variant.cjVariantId.slice(-12)}`,
      unitCost: variant.cost ?? undefined,
      weightGrams: variant.weightGrams ?? undefined,
      imageUrl: variant.imageUrl ?? undefined,
    };
  });

  // --- 3. Collection --------------------------------------------------------
  let collectionIds: string[] | undefined;
  const collectionTitle = options.collectionTitle ?? listing.collectionSuggestion;
  if (collectionTitle) {
    try {
      const collection = await shopifyCollections.ensure(collectionTitle);
      collectionIds = [collection.id];
      record("Collection", "ok", `Filed under "${collection.title}".`);
    } catch (err) {
      record("Collection", "failed", `Could not resolve a collection: ${describeError(err).message}`);
    }
  }

  // --- 4. Create the Shopify product (as a draft) --------------------------
  // Product images plus any distinct variant images. Deduplicated, because a
  // repeated originalSource makes Shopify reject the whole mutation.
  const imageUrls = new Set<string>(images.slice(0, 10));
  for (const variant of variantInputs) {
    if (variant.imageUrl) imageUrls.add(variant.imageUrl);
  }
  const productImages = [...imageUrls].map((url) => ({ url, alt: listing.title }));

  const created = await shopifyProducts.create({
    title: listing.title,
    descriptionHtml: renderDescriptionHtml(listing, shippingNote),
    vendor: cjProduct.supplierName ?? undefined,
    productType: listing.productType,
    tags: listing.tags,
    seoTitle: listing.seoTitle,
    seoDescription: listing.seoDescription,
    status: "DRAFT",
    images: productImages,
    variants: variantInputs,
    collectionIds,
    metafields: [
      { namespace: "cj_fulfilment", key: "cj_product_id", value: cjProduct.cjProductId, type: "single_line_text_field" },
      { namespace: "cj_fulfilment", key: "research_product_id", value: product.id, type: "single_line_text_field" },
    ],
  });

  record("Shopify product", "ok", `Created ${created.variants.length} variants as a draft.`);

  const shopifyProductRow = await prisma.shopifyProduct.create({
    data: {
      productId: product.id,
      shopifyProductId: created.id,
      handle: created.handle,
      shopDomain: shopDomain(),
      status: created.status,
      title: created.title,
      descriptionHtml: renderDescriptionHtml(listing, shippingNote),
      seoTitle: listing.seoTitle,
      seoDescription: listing.seoDescription,
      tagsJson: toJson(listing.tags),
      productType: listing.productType,
      vendor: cjProduct.supplierName,
    },
  });

  await setStatus(product.id, "IMPORTED", `Created in Shopify as ${created.handle}.`, true);

  // --- 5. Variant mapping (before the CJ call, deliberately) ---------------
  const mapped = await mapVariants(shopifyProductRow.id, created, variants);
  record(
    "Variant mapping",
    mapped.length === created.variants.length ? "ok" : "failed",
    `Mapped ${mapped.length} of ${created.variants.length} Shopify variants to CJ variants.`,
  );

  // --- 6. CJ product connection --------------------------------------------
  let cjConnected = false;
  if (cj.isConfigured() && mapped.length > 0) {
    try {
      const result = await cj.connectProduct({
        cjProductId: cjProduct.cjProductId,
        shopifyProductId: created.id,
        shopDomain: shopDomain(),
        variantPairs: mapped.map((m) => ({
          cjVariantId: m.cjVariantVid,
          shopifyVariantId: m.shopifyVariantGid,
          sku: m.sku,
        })),
      });

      cjConnected = result.connected;
      await prisma.shopifyProduct.update({
        where: { id: shopifyProductRow.id },
        data: { cjConnected: true, cjConnectedAt: new Date(), cjConnectionId: result.connectionId ?? null },
      });
      await prisma.variantMapping.updateMany({
        where: { shopifyProductGid: created.id },
        data: { cjConnected: true, cjConnectedAt: new Date() },
      });

      await setStatus(product.id, "CONNECTED_TO_CJ", "CJ acknowledged the product connection.", true);
      record("CJ connection", "ok", `Bound ${mapped.length} variants to CJ for fulfilment.`);
    } catch (err) {
      const message = describeError(err).message;
      record(
        "CJ connection",
        "failed",
        `${message} — the local mapping is saved, so this can be retried without re-importing.`,
      );
      await prisma.shopifyProduct.update({
        where: { id: shopifyProductRow.id },
        data: { syncError: `CJ connection failed: ${message}` },
      });
      await recordEvent(product.id, "cj_connect_failed", message, "warning");
    }
  } else {
    record("CJ connection", "skipped", cj.isConfigured() ? "No variants were mapped." : "CJ is not configured.");
  }

  // --- 7. Stock sync --------------------------------------------------------
  let stockSynced = false;
  try {
    const context = await shopifyProducts.getShopContext();
    if (!context.primaryLocationId) {
      record("Inventory", "failed", "No active fulfilment location was found in Shopify.");
    } else {
      const levels: Array<{ inventoryItemId: string; quantity: number }> = [];
      for (const mapping of mapped) {
        const variant = created.variants.find((v) => v.id === mapping.shopifyVariantGid);
        const cjVariant = variants.find((v) => v.cjVariantId === mapping.cjVariantVid);
        if (!variant?.inventoryItemId || cjVariant?.inventoryQty == null) continue;

        await shopifyInventory.activateAtLocation(variant.inventoryItemId, context.primaryLocationId).catch(() => {
          // Already stocked at this location; setting the quantity still works.
        });
        levels.push({ inventoryItemId: variant.inventoryItemId, quantity: cjVariant.inventoryQty });
      }

      if (levels.length > 0) {
        await shopifyInventory.setQuantities(context.primaryLocationId, levels, "correction");
        stockSynced = true;
        record("Inventory", "ok", `Set stock on ${levels.length} variants from CJ levels.`);
      } else {
        record("Inventory", "skipped", "CJ reported no stock figures to mirror.");
      }
    }
  } catch (err) {
    record("Inventory", "failed", `Stock sync failed: ${describeError(err).message}`);
  }

  // --- 8. Publish, only when the fulfilment path is real -------------------
  let published = false;
  if (options.publish) {
    if (cjConnected && stockSynced) {
      await shopifyProducts.setStatus(created.id, "ACTIVE");
      await prisma.shopifyProduct.update({ where: { id: shopifyProductRow.id }, data: { status: "ACTIVE" } });
      await setStatus(product.id, "LIVE", "Published with CJ fulfilment connected.", true);
      published = true;
      record("Publish", "ok", "Product is live.");
    } else {
      record(
        "Publish",
        "skipped",
        "Left as a draft: publishing requires both a CJ connection and a successful stock sync.",
      );
    }
  } else {
    record("Publish", "skipped", "Left as a draft for review.");
  }

  await prisma.shopifyProduct.update({
    where: { id: shopifyProductRow.id },
    data: { lastSyncedAt: new Date() },
  });

  const numericId = created.id.split("/").pop();
  return {
    productId: product.id,
    shopifyProductId: created.id,
    handle: created.handle,
    adminUrl: `https://${shopDomain()}/admin/products/${numericId}`,
    variantsCreated: created.variants.length,
    variantsMapped: mapped.length,
    cjConnected,
    published,
    steps,
  };
}

/**
 * Persist the Shopify-variant ↔ CJ-variant mapping.
 *
 * Matching is by SKU first (exact and authoritative), then by position as a
 * fallback for variants Shopify renamed. A variant that cannot be matched is
 * left unmapped rather than guessed at — a wrong mapping ships the wrong item.
 */
async function mapVariants(
  shopifyProductRowId: string,
  created: { id: string; variants: Array<{ id: string; sku: string | null; title: string; price: string; inventoryItemId: string | null }> },
  cjVariants: Array<{ id: string; cjVariantId: string; variantSku: string | null }>,
) {
  const mappings: Array<{ shopifyVariantGid: string; cjVariantVid: string; sku: string }> = [];

  for (const [index, variant] of created.variants.entries()) {
    const bySku = variant.sku
      ? cjVariants.find((cv) => cv.variantSku === variant.sku || `CJ-${cv.cjVariantId.slice(-12)}` === variant.sku)
      : undefined;
    const match = bySku ?? (created.variants.length === cjVariants.length ? cjVariants[index] : undefined);

    if (!match) {
      log.warn("no CJ variant matched", { shopifyVariantId: variant.id, sku: variant.sku });
      continue;
    }

    const shopifyVariantRow = await prisma.shopifyVariant.create({
      data: {
        shopifyProductId: shopifyProductRowId,
        shopifyVariantId: variant.id,
        sku: variant.sku,
        title: variant.title,
        price: Number(variant.price),
        inventoryItemId: variant.inventoryItemId,
      },
    });

    await prisma.variantMapping.create({
      data: {
        shopifyVariantId: shopifyVariantRow.id,
        cjVariantId: match.id,
        shopifyProductGid: created.id,
        shopifyVariantGid: variant.id,
        cjProductPid: "",
        cjVariantVid: match.cjVariantId,
        sku: variant.sku ?? match.variantSku ?? "",
      },
    });

    mappings.push({
      shopifyVariantGid: variant.id,
      cjVariantVid: match.cjVariantId,
      sku: variant.sku ?? match.variantSku ?? "",
    });
  }

  // Backfill the CJ product id on every mapping now that they exist.
  const cjProductPid = await prisma.cjVariant
    .findUnique({ where: { cjVariantId: mappings[0]?.cjVariantVid ?? "" }, include: { cjProduct: true } })
    .then((v) => v?.cjProduct.cjProductId);

  if (cjProductPid) {
    await prisma.variantMapping.updateMany({
      where: { shopifyProductGid: created.id },
      data: { cjProductPid },
    });
  }

  return mappings;
}

function buildShippingNote(shippingCost: number | null, destination: string): string | undefined {
  if (shippingCost === null) return undefined;
  return `Shipped to ${destination}. Delivery times vary by destination and are shown at checkout.`;
}

/**
 * A minimal listing built from supplier data alone, used when AI generation is
 * unavailable. It intentionally contains no specifications, benefits or FAQ:
 * those would have to be invented, and an empty section is better than a false
 * one.
 */
function buildFallbackContent(name: string, description: string | null, category: string | null): ListingContent {
  const clean = (description ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);

  const title = name.replace(/\s+/g, " ").trim().slice(0, 120);

  return {
    title,
    hook: clean || title,
    benefits: [],
    features: [],
    specifications: [],
    faq: [],
    seoTitle: title.slice(0, 70),
    seoDescription: (clean || title).slice(0, 160),
    tags: [category, "new arrival"].filter((t): t is string => Boolean(t)).map((t) => t.toLowerCase()),
    productType: category ?? "General",
    collectionSuggestion: category ?? "New Arrivals",
    imagePrompts: [],
  };
}
