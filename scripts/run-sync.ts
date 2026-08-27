/**
 * Supplier sync from the command line.
 *
 *   npm run job:sync            # stock and availability only
 *   npm run job:sync -- --prices  # also adjust prices on supplier cost changes
 */

import { loadEnv } from "./load-env";

loadEnv();

import { detectMomentumLoss, runSync } from "../src/lib/pipeline/sync";
import { prisma } from "../src/lib/db";

async function main() {
  const syncPrices = process.argv.includes("--prices");

  console.log(`Syncing supplier data${syncPrices ? " including prices" : ""}...\n`);

  const result = await runSync({ syncPrices });

  console.log(`  Products checked:  ${result.productsChecked}`);
  console.log(`  Variants updated:  ${result.variantsUpdated}`);
  console.log(`  Went out of stock: ${result.productsOutOfStock}`);
  console.log(`  Restocked:         ${result.productsRestocked}`);
  console.log(`  Price updates:     ${result.priceUpdates}`);

  if (result.alerts.length > 0) {
    console.log(`\n  ${result.alerts.length} alert(s):`);
    for (const alert of result.alerts) console.log(`    - ${alert.title}: ${alert.message}`);
  }

  if (result.errors.length > 0) {
    console.log(`\n  ${result.errors.length} error(s):`);
    for (const error of result.errors) console.log(`    - ${error}`);
  }

  const slipping = await detectMomentumLoss();
  if (slipping.length > 0) {
    console.log(`\n  ${slipping.length} product(s) losing momentum:`);
    for (const product of slipping) {
      console.log(`    - ${product.title}: ${product.delta.toFixed(1)} points`);
    }
  }

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Sync failed:", err);
  await prisma.$disconnect();
  process.exit(1);
});
