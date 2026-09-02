import { prisma, toJson } from "../db";
import { cj, type CallStats } from "../cj/client";
import { gatherSignals } from "../signals/providers";
import { toResearchKeyword } from "../signals/types";
import { calculateProfit, type ProfitResult } from "../economics/calculator";
import { scoreProduct, type ScoreResult, type ScoringInput } from "../scoring/engine";
import { getAssumptions } from "../settings";
import { analyseProduct, aiConfigured, type ResearchAnalysis } from "../ai/analyst";
import { createLogger, describeError } from "../logger";
import { IntegrationNotConfiguredError } from "../errors";
import { recordEvent, setStatus } from "./lifecycle";
import type { NormalisedProduct } from "../cj/types";

const log = createLogger("pipeline:discovery");

/**
 * Discovery and scoring pipeline.
 *
 * One run: search CJ → hydrate each candidate with supplier facts → gather
 * market signals → compute economics → score → persist. Everything a score
 * depended on is written alongside it, so any score can be explained later and
 * so the accumulated history can eventually train a model.
 *
 * Cost control is explicit rather than incidental: the expensive steps
 * (inventory, freight, AI) are gated behind cheaper ones. A product whose
 * margin already fails is never sent for AI analysis.
 */

export interface DiscoveryParams {
  /** Search phrases to run against CJ's catalog. */
  keywords: string[];
  categoryId?: string;
  /** Products to pull per keyword. */
  limitPerKeyword?: number;
  /** Skip products re-analysed within this window, to keep runs cheap. */
  minReanalysisHours?: number;
  /** Run AI analysis for candidates scoring at or above this. */
  aiThreshold?: number;
  trigger?: "manual" | "scheduled" | "api";
}

export interface DiscoveryOutcome {
  runId: string;
  discovered: number;
  scored: number;
  skipped: number;
  errors: string[];
  stats: CallStats & { aiCalls: number; signalCalls: number; aiCostUsd: number };
  topProducts: Array<{ id: string; title: string; score: number }>;
}

/** Threshold at which a scored product is promoted to PROMISING. */
const PROMISING_THRESHOLD = 65;

export async function runDiscovery(params: DiscoveryParams): Promise<DiscoveryOutcome> {
  if (!cj.isConfigured()) {
    throw new IntegrationNotConfiguredError("CJdropshipping", ["CJ_EMAIL", "CJ_API_KEY"]);
  }

  const started = Date.now();
  const assumptions = await getAssumptions();
  const limitPerKeyword = params.limitPerKeyword ?? 20;
  const minReanalysisHours = params.minReanalysisHours ?? 20;
  const aiThreshold = params.aiThreshold ?? 60;

  const stats: CallStats & { aiCalls: number; signalCalls: number; aiCostUsd: number } = {
    apiCalls: 0,
    cacheHits: 0,
    aiCalls: 0,
    signalCalls: 0,
    aiCostUsd: 0,
  };
  const errors: string[] = [];

  const run = await prisma.researchRun.create({
    data: {
      trigger: params.trigger ?? "manual",
      paramsJson: toJson(params),
      status: "RUNNING",
    },
  });

  let discovered = 0;
  let scored = 0;
  let skipped = 0;

  try {
    for (const keyword of params.keywords) {
      let searchResults;
      try {
        searchResults = await cj.searchProducts(
          { keyword, categoryId: params.categoryId, pageSize: limitPerKeyword },
          stats,
        );
      } catch (err) {
        const message = `Search for "${keyword}" failed: ${describeError(err).message}`;
        log.warn(message);
        errors.push(message);
        continue;
      }

      for (const item of searchResults.items.slice(0, limitPerKeyword)) {
        try {
          const outcome = await evaluateCandidate({
            cjProductId: item.cjProductId,
            fallbackTitle: item.name,
            discoveredVia: `cj-search:${keyword}`,
            assumptions,
            stats,
            minReanalysisHours,
            aiThreshold,
            runId: run.id,
          });

          if (outcome === "skipped") skipped++;
          else {
            scored++;
            if (outcome === "new") discovered++;
          }
        } catch (err) {
          const message = `Evaluating ${item.cjProductId} failed: ${describeError(err).message}`;
          log.warn(message, { cjProductId: item.cjProductId });
          errors.push(message);
        }
      }
    }

    const top = await prisma.product.findMany({
      where: { runItems: { some: { runId: run.id } } },
      orderBy: { latestScore: "desc" },
      take: 10,
      select: { id: true, title: true, latestScore: true },
    });

    await prisma.researchRun.update({
      where: { id: run.id },
      data: {
        status: errors.length > 0 ? "PARTIAL" : "COMPLETED",
        productsDiscovered: discovered,
        productsScored: scored,
        productsSkipped: skipped,
        cjApiCalls: stats.apiCalls,
        signalApiCalls: stats.signalCalls,
        aiApiCalls: stats.aiCalls,
        aiCostUsd: stats.aiCostUsd,
        cacheHits: stats.cacheHits,
        errorsJson: errors.length ? toJson(errors) : null,
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      },
    });

    return {
      runId: run.id,
      discovered,
      scored,
      skipped,
      errors,
      stats,
      topProducts: top.map((p) => ({ id: p.id, title: p.title, score: p.latestScore ?? 0 })),
    };
  } catch (err) {
    await prisma.researchRun.update({
      where: { id: run.id },
      data: {
        status: "FAILED",
        errorsJson: toJson([describeError(err).message, ...errors]),
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      },
    });
    throw err;
  }
}

interface EvaluateArgs {
  cjProductId: string;
  fallbackTitle: string;
  discoveredVia: string;
  assumptions: Awaited<ReturnType<typeof getAssumptions>>;
  stats: CallStats & { aiCalls: number; signalCalls: number; aiCostUsd: number };
  minReanalysisHours: number;
  aiThreshold: number;
  runId?: string;
}

/**
 * Evaluate one candidate end to end.
 *
 * Returns "skipped" when the product was analysed recently enough that
 * re-running would only spend API budget for the same answer.
 */
export async function evaluateCandidate(args: EvaluateArgs): Promise<"new" | "rescored" | "skipped"> {
  const existing = await prisma.product.findFirst({
    where: { cjProduct: { cjProductId: args.cjProductId } },
    include: { cjProduct: true },
  });

  if (existing?.latestScoreAt) {
    const ageHours = (Date.now() - existing.latestScoreAt.getTime()) / 3_600_000;
    if (ageHours < args.minReanalysisHours) {
      if (args.runId) {
        await prisma.researchRunItem.upsert({
          where: { runId_productId: { runId: args.runId, productId: existing.id } },
          create: { runId: args.runId, productId: existing.id, action: "skipped", note: "analysed recently" },
          update: {},
        });
      }
      return "skipped";
    }
  }

  // Never re-analyse something the operator has explicitly ruled out.
  if (existing?.status === "REJECTED") return "skipped";

  // --- 1. Supplier facts ----------------------------------------------------
  const detail = await cj.getProduct(args.cjProductId, args.stats);
  const cjProduct = await upsertCjProduct(detail);

  // --- 2. Inventory ---------------------------------------------------------
  const variantIds = detail.variants.map((v) => v.cjVariantId);
  const inventory = variantIds.length ? await cj.getInventory(variantIds.slice(0, 20), args.stats) : new Map();

  let totalInventory: number | undefined;
  let variantsWithStock = 0;
  const reported = [...inventory.values()].filter((v): v is number => typeof v === "number");
  if (reported.length > 0) {
    totalInventory = reported.reduce((a, b) => a + b, 0);
    variantsWithStock = reported.filter((v) => v > 0).length;
  }

  await persistInventoryHistory(inventory);

  // --- 3. Economics ---------------------------------------------------------
  // Use the cheapest variant: it sets the best-case margin, and is what a
  // shopper sees as the "from" price.
  const costs = detail.variants.map((v) => v.cost).filter((c): c is number => typeof c === "number" && c > 0);
  const unitCost = costs.length ? Math.min(...costs) : detail.sellPriceMin;

  let freight: Awaited<ReturnType<typeof cj.getFreight>> = [];
  if (variantIds.length > 0) {
    try {
      freight = await cj.getFreight(
        { cjVariantId: variantIds[0], destCountryCode: args.assumptions.destinationCountry },
        args.stats,
      );
    } catch (err) {
      log.debug("freight quote unavailable", { cjProductId: args.cjProductId, ...describeError(err) });
    }
  }
  const cheapestFreight = freight[0];
  await persistFreight(cjProduct.id, args.assumptions.destinationCountry, freight);

  let profit: ProfitResult | undefined;
  if (unitCost !== undefined && unitCost > 0) {
    profit = calculateProfit({ unitCost, shippingCost: cheapestFreight?.price }, args.assumptions);
  }

  // --- 4. Reviews -----------------------------------------------------------
  let reviews: { count: number; averageScore?: number } = { count: 0 };
  try {
    reviews = await cj.getReviews(args.cjProductId, args.stats);
  } catch {
    // Reviews are optional; absence is recorded by simply having no signal.
  }

  // --- 5. Market signals ----------------------------------------------------
  const keyword = toResearchKeyword(detail.name);
  const { results: signalResults } = await gatherSignals(
    { keyword, countryCode: args.assumptions.destinationCountry, category: detail.categoryName },
    () => args.stats.signalCalls++,
  );

  let searchInterest: number | undefined;
  let trendGrowthPercent: number | undefined;
  const seriesToPersist: Array<{ provider: string; points: Array<{ periodStart: Date; value: number }> }> = [];

  for (const result of signalResults) {
    if (!result.available) continue;
    for (const obs of result.observations) {
      if (obs.kind === "search_trend") searchInterest = obs.value;
    }
    if (result.growthPercent !== undefined) trendGrowthPercent = result.growthPercent;
    if (result.series?.length) seriesToPersist.push({ provider: result.provider, points: result.series });
  }

  // --- 6. Provisional score -------------------------------------------------
  const baseInput: ScoringInput = {
    searchInterest,
    trendGrowthPercent,
    competingListings: detail.listedNum,
    totalInventory,
    variantsWithStock: totalInventory !== undefined ? variantsWithStock : undefined,
    variantCount: detail.variants.length || undefined,
    shippingCost: cheapestFreight?.price,
    shippingDaysMin: cheapestFreight?.minDays,
    shippingDaysMax: cheapestFreight?.maxDays,
    profit,
    unitCost,
    recommendedPrice: profit?.recommendedPrice,
    weightGrams: detail.weightGrams ?? detail.packWeight,
    categoryName: detail.categoryName,
    title: detail.name,
    reviewCount: reviews.count || undefined,
    reviewAverage: reviews.averageScore,
  };

  const provisional = scoreProduct(baseInput, args.assumptions);

  // --- 7. AI analysis, only for candidates that clear the bar ---------------
  // Gated on the provisional score so API spend goes to plausible products.
  let analysis: ResearchAnalysis | undefined;
  let analysisMeta:
    | {
        model: string;
        promptHash: string;
        inputTokens?: number;
        outputTokens?: number;
        cachedInputTokens?: number;
        estimatedCostUsd?: number;
      }
    | undefined;

  if (aiConfigured() && provisional.total >= args.aiThreshold) {
    try {
      const result = await analyseProduct(
        {
          title: detail.name,
          category: detail.categoryName,
          description: detail.description,
          unitCost,
          recommendedPrice: profit?.recommendedPrice,
          netMarginPercent: profit?.netMarginPercent,
          shippingCost: cheapestFreight?.price,
          shippingDaysMin: cheapestFreight?.minDays,
          shippingDaysMax: cheapestFreight?.maxDays,
          totalInventory,
          competingListings: detail.listedNum,
          weightGrams: detail.weightGrams,
          material: detail.material,
          variantSummary: summariseVariants(detail),
          reviewCount: reviews.count || undefined,
          reviewAverage: reviews.averageScore,
          searchInterest,
          trendGrowthPercent,
        },
        () => args.stats.aiCalls++,
      );
      analysis = result.content;
      analysisMeta = result;
      args.stats.aiCostUsd += result.estimatedCostUsd ?? 0;
    } catch (err) {
      log.warn("AI analysis failed", { cjProductId: args.cjProductId, ...describeError(err) });
    }
  }

  // --- 8. Final score, including AI judgements where available -------------
  const finalInput: ScoringInput = analysis
    ? {
        ...baseInput,
        aiImpulseBuy: analysis.scores.impulseBuy,
        aiProblemSolving: analysis.scores.problemSolving,
        aiDifferentiation: analysis.scores.differentiation,
        aiSeasonality: analysis.scores.seasonality,
        aiMarketSize: analysis.scores.marketSize,
        aiRepeatPurchase: analysis.scores.repeatPurchase,
        aiAcquisitionDifficulty: analysis.scores.acquisitionDifficulty,
      }
    : baseInput;

  const finalScore = analysis ? scoreProduct(finalInput, args.assumptions) : provisional;

  // --- 9. Persist -----------------------------------------------------------
  const product = await persistProduct({
    existingId: existing?.id,
    cjProductRowId: cjProduct.id,
    detail,
    keyword,
    discoveredVia: args.discoveredVia,
    score: finalScore,
    profit,
    unitCost,
    shippingCost: cheapestFreight?.price,
    totalInventory,
  });

  await persistScore(product.id, finalScore, finalInput);
  await persistSignals(product.id, signalResults);
  await persistSeries(product.id, seriesToPersist);

  if (analysis && analysisMeta) {
    await prisma.aiAnalysis.create({
      data: {
        productId: product.id,
        kind: "research",
        model: analysisMeta.model,
        promptHash: analysisMeta.promptHash,
        contentJson: toJson(analysis),
        inputTokens: analysisMeta.inputTokens,
        outputTokens: analysisMeta.outputTokens,
        cachedInputTokens: analysisMeta.cachedInputTokens,
        estimatedCostUsd: analysisMeta.estimatedCostUsd,
      },
    });
  }

  await applyDiscoveryStatus(product.id, existing?.status ?? "DISCOVERED", finalScore, totalInventory);

  if (args.runId) {
    await prisma.researchRunItem.upsert({
      where: { runId_productId: { runId: args.runId, productId: product.id } },
      create: {
        runId: args.runId,
        productId: product.id,
        action: existing ? "rescored" : "discovered",
        score: finalScore.total,
      },
      update: { score: finalScore.total },
    });
  }

  return existing ? "rescored" : "new";
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

function summariseVariants(detail: NormalisedProduct): string | undefined {
  if (detail.variants.length === 0) return undefined;
  const axes = new Map<string, Set<string>>();
  for (const v of detail.variants) {
    for (const [k, val] of Object.entries(v.options)) {
      if (!axes.has(k)) axes.set(k, new Set());
      axes.get(k)!.add(val);
    }
  }
  if (axes.size === 0) return `${detail.variants.length} variants`;
  return [...axes.entries()].map(([k, vals]) => `${k}: ${[...vals].join(", ")}`).join(" | ");
}

async function upsertCjProduct(detail: NormalisedProduct) {
  const data = {
    sku: detail.sku,
    name: detail.name,
    nameEn: detail.nameEn,
    description: detail.description,
    categoryId: detail.categoryId,
    categoryName: detail.categoryName,
    supplierName: detail.supplierName,
    supplierId: detail.supplierId,
    sellPriceMin: detail.sellPriceMin,
    sellPriceMax: detail.sellPriceMax,
    weightGrams: detail.weightGrams,
    packWeight: detail.packWeight,
    material: detail.material,
    listedNum: detail.listedNum,
    rawDetail: toJson(detail.raw),
    imagesJson: toJson(detail.images),
    lastFetchedAt: new Date(),
  };

  const cjProduct = await prisma.cjProduct.upsert({
    where: { cjProductId: detail.cjProductId },
    create: { cjProductId: detail.cjProductId, ...data },
    update: data,
  });

  for (const variant of detail.variants) {
    const variantData = {
      cjProductId: cjProduct.id,
      variantSku: variant.sku,
      variantName: variant.name,
      optionsJson: toJson(variant.options),
      cost: variant.cost,
      weightGrams: variant.weightGrams,
      imageUrl: variant.imageUrl,
    };

    const saved = await prisma.cjVariant.upsert({
      where: { cjVariantId: variant.cjVariantId },
      create: { cjVariantId: variant.cjVariantId, ...variantData },
      update: variantData,
    });

    // Record cost movement so margin erosion is visible over time.
    if (variant.cost !== undefined) {
      const last = await prisma.priceHistory.findFirst({
        where: { cjVariantId: saved.id },
        orderBy: { observedAt: "desc" },
      });
      if (!last || Math.abs(last.cost - variant.cost) > 0.001) {
        await prisma.priceHistory.create({ data: { cjVariantId: saved.id, cost: variant.cost } });
      }
    }
  }

  return cjProduct;
}

async function persistInventoryHistory(inventory: Map<string, number | undefined>) {
  for (const [cjVariantId, quantity] of inventory) {
    // `undefined` means CJ did not report — not zero. Recording it as zero
    // would trip out-of-stock protection on a healthy product.
    if (typeof quantity !== "number") continue;

    const variant = await prisma.cjVariant.findUnique({ where: { cjVariantId } });
    if (!variant) continue;

    await prisma.cjVariant.update({
      where: { id: variant.id },
      data: { inventoryQty: quantity, inventoryCheckedAt: new Date() },
    });
    await prisma.inventoryHistory.create({ data: { cjVariantId: variant.id, quantity } });
  }
}

async function persistFreight(
  cjProductRowId: string,
  destCountryCode: string,
  options: Array<{ logisticName?: string; price?: number; minDays?: number; maxDays?: number }>,
) {
  if (options.length === 0) return;

  // Replace previous quotes for this destination rather than accumulating.
  await prisma.freightQuote.deleteMany({ where: { cjProductId: cjProductRowId, destCountryCode } });
  await prisma.freightQuote.createMany({
    data: options.slice(0, 8).map((o, index) => ({
      cjProductId: cjProductRowId,
      destCountryCode,
      logisticName: o.logisticName,
      price: o.price,
      minDays: o.minDays,
      maxDays: o.maxDays,
      isCheapest: index === 0,
    })),
  });
}

async function persistProduct(args: {
  existingId?: string;
  cjProductRowId: string;
  detail: NormalisedProduct;
  keyword: string;
  discoveredVia: string;
  score: ScoreResult;
  profit?: ProfitResult;
  unitCost?: number;
  shippingCost?: number;
  totalInventory?: number;
}) {
  const common = {
    cjProductId: args.cjProductRowId,
    title: args.detail.name,
    researchKeyword: args.keyword,
    category: args.detail.categoryName,
    imageUrl: args.detail.images[0],
    unitCost: args.unitCost,
    shippingCost: args.shippingCost,
    recommendedPrice: args.profit?.recommendedPrice,
    estimatedProfit: args.profit?.netProfit,
    estimatedMargin: args.profit?.netMarginPercent,
    outOfStock: args.totalInventory === 0,
    latestScore: args.score.total,
    latestScoreAt: new Date(),
  };

  if (args.existingId) {
    const previous = await prisma.product.findUnique({
      where: { id: args.existingId },
      select: { latestScore: true },
    });

    return prisma.product.update({
      where: { id: args.existingId },
      data: {
        ...common,
        previousScore: previous?.latestScore ?? null,
        scoreDelta: previous?.latestScore != null ? args.score.total - previous.latestScore : null,
      },
    });
  }

  return prisma.product.create({
    data: { ...common, discoveredVia: args.discoveredVia, status: "DISCOVERED" },
  });
}

async function persistScore(productId: string, score: ScoreResult, input: ScoringInput) {
  await prisma.productScore.create({
    data: {
      productId,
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
      breakdownJson: toJson({ components: score.components, gates: score.gatesApplied, rawTotal: score.rawTotal, input }),
      scorerVersion: score.scorerVersion,
    },
  });
}

async function persistSignals(productId: string, results: Awaited<ReturnType<typeof gatherSignals>>["results"]) {
  const observedAt = new Date();
  for (const result of results) {
    if (!result.available) continue;
    for (const obs of result.observations) {
      await prisma.marketSignal
        .create({
          data: {
            productId,
            kind: obs.kind,
            provider: result.provider,
            value: obs.value,
            confidence: obs.confidence,
            rawValue: obs.rawValue,
            unit: obs.unit,
            observedAt,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        })
        .catch(() => undefined); // Unique clash on a repeat within the same instant.
    }
  }
}

async function persistSeries(
  productId: string,
  series: Array<{ provider: string; points: Array<{ periodStart: Date; value: number }> }>,
) {
  for (const { provider, points } of series) {
    for (const point of points) {
      await prisma.trendPoint
        .upsert({
          where: { productId_provider_periodStart: { productId, provider, periodStart: point.periodStart } },
          create: { productId, provider, periodStart: point.periodStart, value: point.value },
          update: { value: point.value },
        })
        .catch(() => undefined);
    }
  }
}

/** Move a product along the lifecycle based on what the score revealed. */
async function applyDiscoveryStatus(
  productId: string,
  currentStatus: string,
  score: ScoreResult,
  totalInventory: number | undefined,
) {
  // Live products are governed by the sync job, not by research scoring.
  const managedElsewhere = ["IMPORTED", "CONNECTED_TO_CJ", "LIVE", "PAUSED", "REJECTED"];
  if (managedElsewhere.includes(currentStatus)) {
    if (totalInventory === 0 && currentStatus !== "REJECTED") {
      await setStatus(productId, "OUT_OF_STOCK", "CJ reports no sellable stock.");
    }
    return;
  }

  if (totalInventory === 0) {
    await setStatus(productId, "OUT_OF_STOCK", "CJ reports no sellable stock.");
    return;
  }

  if (score.total >= PROMISING_THRESHOLD) {
    await setStatus(productId, "PROMISING", `Scored ${score.total}/100 (${score.confidence.toLowerCase()} confidence).`);
  } else {
    await setStatus(productId, "ANALYZING", `Scored ${score.total}/100 — below the ${PROMISING_THRESHOLD} threshold.`);
    await recordEvent(productId, "score_changed", `Scored ${score.total}/100.`, "info", {
      dataCoverage: score.dataCoverage,
    });
  }
}
