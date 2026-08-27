import { prisma } from "../db";
import { cj, type CallStats } from "../cj/client";
import { shopifyProducts } from "../shopify/products";
import { shopifyInventory } from "../shopify/inventory";
import { shopifyConfigured } from "../shopify/client";
import { getAssumptions } from "../settings";
import { calculateProfit } from "../economics/calculator";
import { createLogger, describeError } from "../logger";
import { recordEvent, setStatus } from "./lifecycle";

const log = createLogger("pipeline:sync");

/**
 * Supplier synchronisation and inventory protection.
 *
 * The store holds no stock of its own, so a Shopify quantity is only ever a
 * claim about what CJ can ship. This job keeps that claim honest.
 *
 * The single most important rule: a *failure to read* CJ stock is never
 * treated as *zero* stock. Collapsing those two cases would pull healthy
 * products off sale during any CJ outage. Unreadable variants are skipped and
 * flagged; only an explicit zero from CJ pauses a product.
 */

export interface SyncOptions {
  /** Limit to one product; otherwise every connected product is synced. */
  productId?: string;
  /** Update Shopify prices when supplier cost has moved materially. */
  syncPrices?: boolean;
  /** Cost change required before prices are touched, as a percentage. */
  priceChangeThreshold?: number;
}

export interface SyncOutcome {
  productsChecked: number;
  variantsUpdated: number;
  productsOutOfStock: number;
  productsRestocked: number;
  priceUpdates: number;
  alerts: Array<{ productId: string; title: string; message: string }>;
  errors: string[];
  stats: CallStats;
}

export async function runSync(options: SyncOptions = {}): Promise<SyncOutcome> {
  const stats: CallStats = { apiCalls: 0, cacheHits: 0 };
  const outcome: SyncOutcome = {
    productsChecked: 0,
    variantsUpdated: 0,
    productsOutOfStock: 0,
    productsRestocked: 0,
    priceUpdates: 0,
    alerts: [],
    errors: [],
    stats,
  };

  if (!cj.isConfigured() || !shopifyConfigured()) {
    outcome.errors.push("Both CJdropshipping and Shopify must be configured before syncing.");
    return outcome;
  }

  const assumptions = await getAssumptions();
  const threshold = options.priceChangeThreshold ?? 10;

  const products = await prisma.product.findMany({
    where: {
      ...(options.productId ? { id: options.productId } : {}),
      shopifyProduct: { isNot: null },
      status: { notIn: ["REJECTED"] },
    },
    include: {
      cjProduct: { include: { variants: true } },
      shopifyProduct: { include: { variants: { include: { mapping: true } } } },
    },
  });

  if (products.length === 0) return outcome;

  let locationId: string | null = null;
  try {
    locationId = (await shopifyProducts.getShopContext()).primaryLocationId;
  } catch (err) {
    outcome.errors.push(`Could not resolve a Shopify location: ${describeError(err).message}`);
    return outcome;
  }
  if (!locationId) {
    outcome.errors.push("Shopify has no active fulfilment location.");
    return outcome;
  }

  for (const product of products) {
    if (!product.shopifyProduct || !product.cjProduct) continue;
    outcome.productsChecked++;

    try {
      const mappings = product.shopifyProduct.variants
        .map((v) => v.mapping)
        .filter((m): m is NonNullable<typeof m> => m !== null && m.active);

      if (mappings.length === 0) {
        outcome.alerts.push({
          productId: product.id,
          title: product.title,
          message: "No active variant mapping — this listing cannot be fulfilled through CJ.",
        });
        await prisma.product.update({
          where: { id: product.id },
          data: { alert: "No CJ variant mapping. Orders on this product cannot be fulfilled automatically." },
        });
        continue;
      }

      // --- Inventory ------------------------------------------------------
      const cjVariantIds = mappings.map((m) => m.cjVariantVid);
      const inventory = await cj.getInventory(cjVariantIds, stats);

      const levels: Array<{ inventoryItemId: string; quantity: number }> = [];
      const unreadable: string[] = [];
      let reportedTotal = 0;
      let anyReported = false;

      for (const mapping of mappings) {
        const quantity = inventory.get(mapping.cjVariantVid);
        const shopifyVariant = product.shopifyProduct.variants.find((v) => v.mapping?.id === mapping.id);

        if (typeof quantity !== "number") {
          // CJ did not answer for this variant. Leave Shopify untouched.
          unreadable.push(mapping.sku || mapping.cjVariantVid);
          continue;
        }

        anyReported = true;
        reportedTotal += quantity;

        const cjVariantRow = product.cjProduct.variants.find((v) => v.cjVariantId === mapping.cjVariantVid);
        if (cjVariantRow) {
          await prisma.cjVariant.update({
            where: { id: cjVariantRow.id },
            data: { inventoryQty: quantity, inventoryCheckedAt: new Date() },
          });
          await prisma.inventoryHistory.create({ data: { cjVariantId: cjVariantRow.id, quantity } });
        }

        if (shopifyVariant?.inventoryItemId && shopifyVariant.inventoryQty !== quantity) {
          levels.push({ inventoryItemId: shopifyVariant.inventoryItemId, quantity });
          await prisma.shopifyVariant.update({
            where: { id: shopifyVariant.id },
            data: { inventoryQty: quantity },
          });
        }
      }

      if (levels.length > 0) {
        await shopifyInventory.setQuantities(locationId, levels, "correction");
        outcome.variantsUpdated += levels.length;
      }

      if (unreadable.length > 0) {
        const message = `CJ did not report stock for ${unreadable.length} variant(s). Their Shopify quantities were left unchanged.`;
        outcome.alerts.push({ productId: product.id, title: product.title, message });
        await recordEvent(product.id, "inventory_unreadable", message, "warning", { skus: unreadable });
      }

      // --- Out-of-stock protection ----------------------------------------
      // Only an affirmative zero from CJ triggers this.
      if (anyReported && reportedTotal === 0) {
        if (!product.outOfStock) {
          outcome.productsOutOfStock++;
          await prisma.product.update({
            where: { id: product.id },
            data: {
              outOfStock: true,
              alert: "CJ reports zero stock across every mapped variant. The listing has been unpublished.",
            },
          });

          // Unpublish rather than leaving it sellable.
          await shopifyProducts.setStatus(product.shopifyProduct.shopifyProductId, "DRAFT").catch((err) => {
            outcome.errors.push(`Could not unpublish ${product.title}: ${describeError(err).message}`);
          });
          await prisma.shopifyProduct.update({
            where: { id: product.shopifyProduct.id },
            data: { status: "DRAFT" },
          });

          await setStatus(product.id, "OUT_OF_STOCK", "CJ stock exhausted; unpublished automatically.", true);
          await recordEvent(
            product.id,
            "went_out_of_stock",
            "CJ reported zero stock across all mapped variants; the product was unpublished.",
            "error",
          );
          outcome.alerts.push({
            productId: product.id,
            title: product.title,
            message: "Out of stock at CJ — unpublished to prevent overselling.",
          });
        }
      } else if (anyReported && reportedTotal > 0 && product.outOfStock) {
        // Restocked: clear the flag, but leave republishing to the operator.
        outcome.productsRestocked++;
        await prisma.product.update({
          where: { id: product.id },
          data: { outOfStock: false, alert: null },
        });
        await setStatus(product.id, "PAUSED", `CJ stock recovered (${reportedTotal} units). Ready to republish.`, true);
        await recordEvent(product.id, "restocked", `CJ stock recovered: ${reportedTotal} units.`, "info");
        outcome.alerts.push({
          productId: product.id,
          title: product.title,
          message: `Back in stock at CJ (${reportedTotal} units) — republish when ready.`,
        });
      }

      // --- Price drift ------------------------------------------------------
      if (options.syncPrices) {
        const updates: Array<{ variantId: string; price: number }> = [];

        for (const mapping of mappings) {
          const cjVariantRow = product.cjProduct.variants.find((v) => v.cjVariantId === mapping.cjVariantVid);
          const shopifyVariant = product.shopifyProduct.variants.find((v) => v.mapping?.id === mapping.id);
          if (!cjVariantRow?.cost || !shopifyVariant?.price) continue;

          const profit = calculateProfit({ unitCost: cjVariantRow.cost, shippingCost: product.shippingCost ?? undefined }, assumptions);
          const drift = Math.abs(profit.recommendedPrice - shopifyVariant.price) / shopifyVariant.price * 100;

          if (drift >= threshold) {
            updates.push({ variantId: mapping.shopifyVariantGid, price: profit.recommendedPrice });
          }
        }

        if (updates.length > 0) {
          await shopifyProducts.updateVariantPrices(product.shopifyProduct.shopifyProductId, updates);
          outcome.priceUpdates += updates.length;
          await recordEvent(
            product.id,
            "price_updated",
            `Adjusted ${updates.length} variant price(s) after a supplier cost change of ${threshold}% or more.`,
            "info",
          );
        }
      }

      await prisma.shopifyProduct.update({
        where: { id: product.shopifyProduct.id },
        data: { lastSyncedAt: new Date(), syncError: null },
      });
    } catch (err) {
      const message = `Sync failed for "${product.title}": ${describeError(err).message}`;
      log.warn(message, { productId: product.id });
      outcome.errors.push(message);

      if (product.shopifyProduct) {
        await prisma.shopifyProduct.update({
          where: { id: product.shopifyProduct.id },
          data: { syncError: describeError(err).message },
        });
      }
    }
  }

  log.info("sync complete", {
    checked: outcome.productsChecked,
    updated: outcome.variantsUpdated,
    outOfStock: outcome.productsOutOfStock,
  });

  return outcome;
}

/**
 * Re-score every product already imported, so momentum loss on a live listing
 * becomes visible. Products whose score has fallen materially are flagged.
 */
export async function detectMomentumLoss(dropThreshold = 12): Promise<Array<{ productId: string; title: string; delta: number }>> {
  const slipping = await prisma.product.findMany({
    where: {
      status: { in: ["LIVE", "CONNECTED_TO_CJ", "IMPORTED"] },
      scoreDelta: { lt: -dropThreshold },
    },
    select: { id: true, title: true, scoreDelta: true },
  });

  for (const product of slipping) {
    await setStatus(
      product.id,
      "LOSING_MOMENTUM",
      `Score fell ${Math.abs(product.scoreDelta ?? 0).toFixed(1)} points since the previous run.`,
      true,
    );
  }

  return slipping.map((p) => ({ productId: p.id, title: p.title, delta: p.scoreDelta ?? 0 }));
}
