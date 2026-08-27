/**
 * Discovery run from the command line.
 *
 *   npm run job:discover -- "posture corrector" "led strip light"
 *
 * Useful for cron on a host that cannot reach the HTTP job endpoint.
 */

import { loadEnv } from "./load-env";

loadEnv();

import { runDiscovery } from "../src/lib/pipeline/discovery";
import { prisma } from "../src/lib/db";

async function main() {
  const keywords = process.argv.slice(2).filter(Boolean);

  if (keywords.length === 0) {
    console.error('Usage: npm run job:discover -- "keyword one" "keyword two"');
    process.exit(1);
  }

  console.log(`Running discovery for: ${keywords.join(", ")}\n`);

  const result = await runDiscovery({ keywords, trigger: "scheduled" });

  console.log(`Run ${result.runId}`);
  console.log(`  Scored:     ${result.scored}`);
  console.log(`  New:        ${result.discovered}`);
  console.log(`  Skipped:    ${result.skipped}`);
  console.log(`  CJ calls:   ${result.stats.apiCalls} (${result.stats.cacheHits} from cache)`);
  console.log(`  AI calls:   ${result.stats.aiCalls}`);

  if (result.errors.length > 0) {
    console.log(`\n  ${result.errors.length} error(s):`);
    for (const error of result.errors.slice(0, 10)) console.log(`    - ${error}`);
  }

  if (result.topProducts.length > 0) {
    console.log("\nTop candidates:");
    for (const [index, product] of result.topProducts.entries()) {
      console.log(`  ${index + 1}. ${product.score.toFixed(1)}  ${product.title.slice(0, 62)}`);
    }
  }

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Discovery failed:", err);
  await prisma.$disconnect();
  process.exit(1);
});
