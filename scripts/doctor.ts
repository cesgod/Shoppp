/**
 * Connectivity and configuration check.
 *
 * Run with `npm run doctor`. Verifies each integration by making a real call
 * rather than only checking that a variable is set — a present-but-wrong
 * credential is the failure mode that actually wastes time.
 */

import { loadEnv } from "./load-env";

loadEnv();

import { integrationStatuses } from "../src/lib/env";
import { cj } from "../src/lib/cj/client";
import { shopifyProducts } from "../src/lib/shopify/products";
import { shopifyConfigured } from "../src/lib/shopify/client";
import { activeProviders } from "../src/lib/signals/providers";
import { aiConfigured, verifyAiCredentials } from "../src/lib/ai/analyst";
import { prisma } from "../src/lib/db";

const tick = (ok: boolean) => (ok ? "[32m✓[0m" : "[31m✕[0m");
const warn = "[33m![0m";

async function main() {
  console.log("\nWinning Product System — configuration check\n");

  // --- Database -------------------------------------------------------------
  try {
    const count = await prisma.product.count();
    console.log(`${tick(true)} Database reachable — ${count} products stored`);
  } catch (err) {
    console.log(`${tick(false)} Database unreachable: ${err instanceof Error ? err.message : String(err)}`);
    console.log("   Run: npm run db:push");
  }

  // --- Credentials present --------------------------------------------------
  console.log("\nCredentials:");
  for (const integration of integrationStatuses()) {
    if (integration.configured) {
      console.log(`  ${tick(true)} ${integration.label}`);
    } else {
      console.log(`  ${warn} ${integration.label} — set ${integration.requires.join(", ")}`);
      console.log(`     ${integration.impact}`);
    }
  }

  // --- Live checks ----------------------------------------------------------
  console.log("\nLive connectivity:");

  if (cj.isConfigured()) {
    const result = await cj.verifyCredentials();
    if (result.ok) {
      console.log(`  ${tick(true)} CJdropshipping authenticated`);
      try {
        const search = await cj.searchProducts({ keyword: "phone holder", pageSize: 3 });
        console.log(`     Catalog reachable — ${search.total} results for a sample query`);
      } catch (err) {
        console.log(`  ${warn} CJ search failed: ${err instanceof Error ? err.message : String(err)}`);
        console.log("     Endpoint paths can be overridden via CJ_EP_* variables if CJ has moved them.");
      }
    } else {
      console.log(`  ${tick(false)} CJdropshipping: ${result.reason}`);
    }
  } else {
    console.log(`  ${warn} CJdropshipping skipped — not configured`);
  }

  if (shopifyConfigured()) {
    try {
      const context = await shopifyProducts.getShopContext();
      console.log(`  ${tick(true)} Shopify: ${context.name} (${context.currencyCode})`);
      if (context.primaryLocationId) {
        console.log(`     Fulfilment location resolved`);
      } else {
        console.log(`  ${warn} No active fulfilment location — inventory sync will not work`);
      }
    } catch (err) {
      console.log(`  ${tick(false)} Shopify: ${err instanceof Error ? err.message : String(err)}`);
      console.log("     Check the token's scopes: write_products, read_products, write_inventory, read_inventory, read_locations.");
    }
  } else {
    console.log(`  ${warn} Shopify skipped — not configured`);
  }

  const providers = activeProviders();
  if (providers.length > 0) {
    for (const provider of providers) {
      const result = await provider.fetch({ keyword: "yoga mat", countryCode: "US" });
      if (result.available) {
        console.log(`  ${tick(true)} ${provider.label} — ${result.observations.length} signals returned`);
      } else {
        console.log(`  ${tick(false)} ${provider.label}: ${result.reason}`);
      }
    }
  } else {
    console.log(`  ${warn} No trend provider configured — demand and trend components will be excluded from scores`);
  }

  if (aiConfigured()) {
    // A present key says nothing about whether it is valid, funded, or
    // permitted to use the configured model. Spend a few tokens to find out.
    const ai = await verifyAiCredentials();
    if (ai.ok) {
      console.log(`  ${tick(true)} AI analysis — authenticated against ${ai.model}`);
    } else {
      console.log(`  ${tick(false)} AI analysis: ${ai.reason}`);
    }
  } else {
    console.log(`  ${warn} AI analysis skipped — written analysis and listing copy unavailable`);
  }

  console.log("\nDone.\n");
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("\nDoctor failed:", err);
  await prisma.$disconnect();
  process.exit(1);
});
