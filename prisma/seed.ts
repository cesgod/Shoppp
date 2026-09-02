/**
 * Demo seed.
 *
 *   npm run db:seed         # insert demo products
 *   npm run db:seed -- --clear   # remove them again
 *
 * This exists so the dashboard can be explored before CJ credentials are
 * working. Two rules keep it honest:
 *
 *  * Every demo product is titled "[DEMO]" and carries `discoveredVia:
 *    "demo-seed"`, so it is obvious on screen and removable in one command.
 *    The dashboard shows a banner while any demo row exists.
 *
 *  * The scores are NOT hardcoded. Each product's supplier facts are run
 *    through the real profit calculator and the real scoring engine, so what
 *    you see is the actual system behaving on plausible inputs — including the
 *    cases that matter most: a component with no data rendering as "No data"
 *    rather than zero, and a popular-but-unfulfillable product being capped.
 */

import { loadEnv } from "../scripts/load-env";

loadEnv();

import { prisma, toJson } from "../src/lib/db";
import { calculateProfit, DEFAULT_ASSUMPTIONS } from "../src/lib/economics/calculator";
import { scoreProduct, type ScoringInput } from "../src/lib/scoring/engine";

const DEMO_MARKER = "demo-seed";

interface DemoProduct {
  cjProductId: string;
  name: string;
  category: string;
  supplier: string;
  unitCost: number;
  shippingCost?: number;
  shippingDaysMin?: number;
  shippingDaysMax?: number;
  weightGrams: number;
  stockPerVariant: number[];
  competingListings: number;
  competingStores?: number;
  /** Omitted for one product, to show an unmeasured component. */
  searchInterest?: number;
  trendGrowthPercent?: number;
  variants: Array<{ name: string; options: Record<string, string> }>;
  /** Why this product is in the demo set. */
  demonstrates: string;
}

const DEMO_PRODUCTS: DemoProduct[] = [
  {
    cjProductId: "DEMO-0001",
    name: "[DEMO] Magnetic Cable Organiser Set",
    category: "Desk Accessories",
    supplier: "Demo Supplier Co.",
    unitCost: 3.1,
    shippingCost: 1.9,
    shippingDaysMin: 6,
    shippingDaysMax: 11,
    weightGrams: 90,
    stockPerVariant: [820, 640, 510],
    competingListings: 34,
    competingStores: 12,
    searchInterest: 71,
    trendGrowthPercent: 38,
    variants: [
      { name: "Black", options: { Color: "Black" } },
      { name: "White", options: { Color: "White" } },
      { name: "Grey", options: { Color: "Grey" } },
    ],
    demonstrates: "A strong opportunity: healthy margin, deep stock, rising interest, light competition.",
  },
  {
    cjProductId: "DEMO-0002",
    name: "[DEMO] Insulated Travel Tumbler 500ml",
    category: "Drinkware",
    supplier: "Demo Supplier Co.",
    unitCost: 6.4,
    shippingCost: 4.2,
    shippingDaysMin: 8,
    shippingDaysMax: 14,
    weightGrams: 380,
    stockPerVariant: [260, 180],
    competingListings: 190,
    competingStores: 85,
    searchInterest: 58,
    trendGrowthPercent: 6,
    variants: [
      { name: "Matte Black", options: { Color: "Matte Black" } },
      { name: "Steel", options: { Color: "Steel" } },
    ],
    demonstrates: "A solid mid-range candidate in a more contested category.",
  },
  {
    cjProductId: "DEMO-0003",
    name: "[DEMO] LED Strip Light 5m Kit",
    category: "Home Lighting",
    supplier: "Demo Supplier Co.",
    unitCost: 11.8,
    shippingCost: 7.4,
    shippingDaysMin: 9,
    shippingDaysMax: 16,
    weightGrams: 520,
    stockPerVariant: [430, 380],
    competingListings: 870,
    competingStores: 240,
    searchInterest: 94,
    trendGrowthPercent: 12,
    variants: [
      { name: "5m", options: { Length: "5m" } },
      { name: "10m", options: { Length: "10m" } },
    ],
    demonstrates: "High demand, but heavy saturation and a thin margin drag the score down.",
  },
  {
    cjProductId: "DEMO-0004",
    name: "[DEMO] Silicone Baking Mat Pair",
    category: "Kitchen",
    supplier: "Demo Supplier Co.",
    unitCost: 2.4,
    shippingCost: 2.1,
    shippingDaysMin: 7,
    shippingDaysMax: 12,
    weightGrams: 210,
    stockPerVariant: [0, 0],
    competingListings: 61,
    competingStores: 22,
    searchInterest: 66,
    trendGrowthPercent: 21,
    variants: [
      { name: "Small", options: { Size: "Small" } },
      { name: "Large", options: { Size: "Large" } },
    ],
    demonstrates: "Good economics and demand, but zero supplier stock caps the score at 20.",
  },
  {
    cjProductId: "DEMO-0005",
    name: "[DEMO] Compact Folding Laptop Stand",
    category: "Desk Accessories",
    supplier: "Demo Supplier Co.",
    unitCost: 8.9,
    shippingCost: 5.6,
    shippingDaysMin: 22,
    shippingDaysMax: 38,
    weightGrams: 640,
    stockPerVariant: [340],
    competingListings: 120,
    competingStores: 45,
    searchInterest: 62,
    trendGrowthPercent: 15,
    variants: [{ name: "Aluminium", options: { Material: "Aluminium" } }],
    demonstrates: "A 38-day delivery window caps the score at 60 regardless of its other merits.",
  },
  {
    cjProductId: "DEMO-0006",
    name: "[DEMO] Reusable Produce Bag Set",
    category: "Kitchen",
    supplier: "Demo Supplier Co.",
    unitCost: 2.9,
    shippingCost: 2.4,
    shippingDaysMin: 7,
    shippingDaysMax: 13,
    weightGrams: 130,
    stockPerVariant: [590, 470],
    competingListings: 48,
    competingStores: 18,
    // No trend provider configured for this one — demand and trend stay unmeasured.
    variants: [
      { name: "Set of 5", options: { Pack: "Set of 5" } },
      { name: "Set of 9", options: { Pack: "Set of 9" } },
    ],
    demonstrates:
      "No trend data available: demand and trend render as 'No data', and confidence drops accordingly.",
  },
];

async function clearDemo(): Promise<number> {
  // Cascades remove scores, signals, events and variants with the products.
  const products = await prisma.product.findMany({
    where: { discoveredVia: DEMO_MARKER },
    select: { id: true, cjProductId: true },
  });

  await prisma.product.deleteMany({ where: { discoveredVia: DEMO_MARKER } });

  const cjIds = products.map((p) => p.cjProductId).filter((id): id is string => Boolean(id));
  if (cjIds.length > 0) {
    await prisma.cjProduct.deleteMany({ where: { id: { in: cjIds } } });
  }
  await prisma.researchRun.deleteMany({ where: { trigger: DEMO_MARKER } });

  return products.length;
}

async function seed(): Promise<void> {
  const assumptions = DEFAULT_ASSUMPTIONS;

  const run = await prisma.researchRun.create({
    data: {
      trigger: DEMO_MARKER,
      paramsJson: toJson({ note: "Demo data — not a real research run." }),
      status: "COMPLETED",
      productsDiscovered: DEMO_PRODUCTS.length,
      productsScored: DEMO_PRODUCTS.length,
      startedAt: new Date(Date.now() - 90_000),
      finishedAt: new Date(),
      durationMs: 90_000,
    },
  });

  for (const demo of DEMO_PRODUCTS) {
    const cjProduct = await prisma.cjProduct.create({
      data: {
        cjProductId: demo.cjProductId,
        name: demo.name,
        nameEn: demo.name,
        description: `Demo record for exploring the dashboard. ${demo.demonstrates}`,
        categoryName: demo.category,
        supplierName: demo.supplier,
        sellPriceMin: demo.unitCost,
        sellPriceMax: demo.unitCost * 1.3,
        weightGrams: demo.weightGrams,
        listedNum: demo.competingListings,
        // No image: a fabricated CDN URL would simply fail to load, and the
        // card's "No image" state is the honest rendering.
        imagesJson: toJson([]),
      },
    });

    for (const [index, variant] of demo.variants.entries()) {
      const quantity = demo.stockPerVariant[index] ?? 0;
      const created = await prisma.cjVariant.create({
        data: {
          cjProductId: cjProduct.id,
          cjVariantId: `${demo.cjProductId}-V${index + 1}`,
          variantSku: `${demo.cjProductId}-${index + 1}`,
          variantName: variant.name,
          optionsJson: toJson(variant.options),
          cost: demo.unitCost + index * 0.4,
          weightGrams: demo.weightGrams,
          inventoryQty: quantity,
          inventoryCheckedAt: new Date(),
        },
      });
      await prisma.inventoryHistory.create({ data: { cjVariantId: created.id, quantity } });
      await prisma.priceHistory.create({ data: { cjVariantId: created.id, cost: demo.unitCost + index * 0.4 } });
    }

    // --- Real economics and real scoring, on demo inputs -------------------
    const profit = calculateProfit({ unitCost: demo.unitCost, shippingCost: demo.shippingCost }, assumptions);

    const totalInventory = demo.stockPerVariant.reduce((a, b) => a + b, 0);
    const input: ScoringInput = {
      searchInterest: demo.searchInterest,
      trendGrowthPercent: demo.trendGrowthPercent,
      competingListings: demo.competingListings,
      competingStores: demo.competingStores,
      totalInventory,
      variantsWithStock: demo.stockPerVariant.filter((q) => q > 0).length,
      variantCount: demo.variants.length,
      shippingCost: demo.shippingCost,
      shippingDaysMin: demo.shippingDaysMin,
      shippingDaysMax: demo.shippingDaysMax,
      profit,
      unitCost: demo.unitCost,
      recommendedPrice: profit.recommendedPrice,
      weightGrams: demo.weightGrams,
      categoryName: demo.category,
      title: demo.name,
    };

    const score = scoreProduct(input, assumptions);

    const product = await prisma.product.create({
      data: {
        cjProductId: cjProduct.id,
        title: demo.name,
        researchKeyword: demo.category.toLowerCase(),
        category: demo.category,
        discoveredVia: DEMO_MARKER,
        notes: demo.demonstrates,
        status: totalInventory === 0 ? "OUT_OF_STOCK" : score.total >= 65 ? "PROMISING" : "ANALYZING",
        unitCost: demo.unitCost,
        shippingCost: demo.shippingCost,
        recommendedPrice: profit.recommendedPrice,
        estimatedProfit: profit.netProfit,
        estimatedMargin: profit.netMarginPercent,
        outOfStock: totalInventory === 0,
        latestScore: score.total,
        latestScoreAt: new Date(),
      },
    });

    await prisma.productScore.create({
      data: {
        productId: product.id,
        total: score.total,
        demand: score.components.demand.value,
        trend: score.components.trend.value,
        margin: score.components.margin.value,
        appeal: score.components.appeal.value,
        shipping: score.components.shipping.value,
        availability: score.components.availability.value,
        competition: score.components.competition.value,
        saturation: score.components.saturation.value,
        risk: score.components.risk.value,
        dataCoverage: score.dataCoverage,
        confidence: score.confidence,
        breakdownJson: toJson({
          components: score.components,
          gates: score.gatesApplied,
          rawTotal: score.rawTotal,
          input,
        }),
        scorerVersion: score.scorerVersion,
      },
    });

    await prisma.researchRunItem.create({
      data: { runId: run.id, productId: product.id, action: "discovered", score: score.total },
    });

    await prisma.productEvent.create({
      data: {
        productId: product.id,
        kind: "seeded",
        message: `Demo record. ${demo.demonstrates}`,
        level: "info",
      },
    });

    const caps = score.gatesApplied.length > 0 ? ` (capped: ${score.gatesApplied.map((g) => g.rule).join(", ")})` : "";
    console.log(`  ${score.total.toFixed(1).padStart(5)}  ${demo.name}${caps}`);
  }
}

async function main() {
  const clearOnly = process.argv.includes("--clear");

  const removed = await clearDemo();
  if (removed > 0) console.log(`Removed ${removed} existing demo product(s).`);

  if (clearOnly) {
    console.log("Demo data cleared.\n");
    await prisma.$disconnect();
    return;
  }

  console.log("\nSeeding demo products (scores computed by the real engine):\n");
  await seed();

  console.log(`\n${DEMO_PRODUCTS.length} demo products created.`);
  console.log("Start the app with `npm run dev` and open http://localhost:3000");
  console.log("Remove them again with `npm run db:seed -- --clear`\n");

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Seed failed:", err);
  await prisma.$disconnect();
  process.exit(1);
});
