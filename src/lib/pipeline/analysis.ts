import { prisma, parseJson, toJson } from "../db";
import {
  aiConfigured,
  analyseProduct,
  researchPromptHash,
  type ProductFacts,
  type ResearchAnalysis,
} from "../ai/analyst";
import { scoreProduct, type ScoringInput } from "../scoring/engine";
import { getAssumptions } from "../settings";
import { createLogger } from "../logger";
import { IntegrationNotConfiguredError, NotFoundError, PipelineError } from "../errors";
import { recordEvent, setStatus } from "./lifecycle";

const log = createLogger("pipeline:analysis");

/**
 * On-demand AI analysis for a single product.
 *
 * Discovery only analyses candidates that clear a score threshold, which is the
 * right default for API spend but leaves two gaps this closes: a product that
 * scored just below the bar and deserves a second look, and — more commonly —
 * every product already discovered before an Anthropic key was configured at
 * all. Without this, adding the key later would leave the existing catalog
 * permanently unanalysed.
 *
 * Re-scoring afterwards reuses the scoring inputs stored alongside the previous
 * score rather than re-fetching CJ. That keeps the operation to a single AI
 * call, and it means the resulting score is directly comparable to the previous
 * one — the only thing that changed is the AI's contribution.
 */

export interface AnalysisOutcome {
  productId: string;
  reused: boolean;
  analysis: ResearchAnalysis;
  model: string;
  previousScore: number | null;
  newScore: number | null;
  estimatedCostUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Set when the score could not be recomputed, with the reason. */
  rescoreSkipped?: string;
}

export async function generateAnalysis(
  productId: string,
  options: { force?: boolean } = {},
): Promise<AnalysisOutcome> {
  if (!aiConfigured()) {
    throw new IntegrationNotConfiguredError("AI analysis", ["ANTHROPIC_API_KEY"]);
  }

  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: {
      cjProduct: { include: { variants: true, freight: { where: { isCheapest: true }, take: 1 } } },
      scores: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  if (!product) throw new NotFoundError("Product");
  if (!product.cjProduct) {
    throw new PipelineError("analysis", "This product has no linked supplier record to analyse.");
  }

  const facts = buildFacts(product);
  const promptHash = researchPromptHash(facts);

  // --- Reuse ---------------------------------------------------------------
  // The prompt hash covers every fact the model would see, so an identical
  // hash means an identical question. Re-asking it would be paying twice for
  // the same answer.
  if (!options.force) {
    const existing = await prisma.aiAnalysis.findFirst({
      where: { productId, kind: "research", promptHash },
      orderBy: { createdAt: "desc" },
    });

    if (existing) {
      const analysis = parseJson<ResearchAnalysis | null>(existing.contentJson, null);
      if (analysis) {
        log.info("reusing stored analysis", { productId, promptHash });
        return {
          productId,
          reused: true,
          analysis,
          model: existing.model,
          previousScore: product.latestScore,
          newScore: product.latestScore,
          inputTokens: existing.inputTokens ?? undefined,
          outputTokens: existing.outputTokens ?? undefined,
          estimatedCostUsd: existing.estimatedCostUsd ?? undefined,
        };
      }
    }
  }

  // --- Generate ------------------------------------------------------------
  const result = await analyseProduct(facts);

  await prisma.aiAnalysis.create({
    data: {
      productId,
      kind: "research",
      model: result.model,
      promptHash: result.promptHash,
      contentJson: toJson(result.content),
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      cachedInputTokens: result.cachedInputTokens,
      estimatedCostUsd: result.estimatedCostUsd,
    },
  });

  await recordEvent(productId, "analysis_generated", `AI analysis generated with ${result.model}.`, "info", {
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  });

  // --- Re-score ------------------------------------------------------------
  const rescore = await rescoreWithAnalysis(productId, product.scores[0] ?? null, result.content);

  return {
    productId,
    reused: false,
    analysis: result.content,
    model: result.model,
    previousScore: product.latestScore,
    newScore: rescore.newScore,
    estimatedCostUsd: result.estimatedCostUsd,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    cachedInputTokens: result.cachedInputTokens,
    rescoreSkipped: rescore.skipped,
  };
}

/**
 * Recompute the score with the AI's judgements folded in.
 *
 * The previous score's stored `input` is the full ScoringInput that produced
 * it, so the only delta is the AI contribution. If no prior score exists — or
 * its breakdown is unreadable — the score is left untouched rather than
 * recomputed from a partial input, which would produce a number that looks
 * comparable to the old one but is not.
 */
async function rescoreWithAnalysis(
  productId: string,
  previous: { id: string; total: number; breakdownJson: string } | null,
  analysis: ResearchAnalysis,
): Promise<{ newScore: number | null; skipped?: string }> {
  if (!previous) {
    return { newScore: null, skipped: "No previous score to build on; run discovery to score this product." };
  }

  const breakdown = parseJson<{ input?: ScoringInput }>(previous.breakdownJson, {});
  if (!breakdown.input) {
    return { newScore: null, skipped: "The previous score did not record its inputs, so it cannot be recomputed." };
  }

  const assumptions = await getAssumptions();
  const input: ScoringInput = {
    ...breakdown.input,
    aiImpulseBuy: analysis.scores.impulseBuy,
    aiProblemSolving: analysis.scores.problemSolving,
    aiDifferentiation: analysis.scores.differentiation,
    aiSeasonality: analysis.scores.seasonality,
    aiMarketSize: analysis.scores.marketSize,
    aiRepeatPurchase: analysis.scores.repeatPurchase,
    aiAcquisitionDifficulty: analysis.scores.acquisitionDifficulty,
  };

  const score = scoreProduct(input, assumptions);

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
      breakdownJson: toJson({
        components: score.components,
        gates: score.gatesApplied,
        rawTotal: score.rawTotal,
        input,
      }),
      scorerVersion: score.scorerVersion,
    },
  });

  await prisma.product.update({
    where: { id: productId },
    data: {
      previousScore: previous.total,
      latestScore: score.total,
      latestScoreAt: new Date(),
      scoreDelta: score.total - previous.total,
    },
  });

  // Promote a product that clears the bar once the AI signals are included.
  if (score.total >= 65) {
    await setStatus(productId, "PROMISING", `Scored ${score.total}/100 after AI analysis.`).catch(() => undefined);
  }

  log.info("rescored after analysis", { productId, from: previous.total, to: score.total });
  return { newScore: score.total };
}

type ProductWithSupplier = {
  title: string;
  unitCost: number | null;
  shippingCost: number | null;
  recommendedPrice: number | null;
  estimatedMargin: number | null;
  cjProduct: {
    categoryName: string | null;
    description: string | null;
    weightGrams: number | null;
    material: string | null;
    listedNum: number | null;
    variants: Array<{ variantName: string | null; inventoryQty: number | null }>;
    freight: Array<{ minDays: number | null; maxDays: number | null }>;
  } | null;
};

/** Assemble the fact sheet from stored supplier data. */
function buildFacts(product: ProductWithSupplier): ProductFacts {
  const cj = product.cjProduct;

  // Only variants CJ actually reported on contribute; absence stays absence.
  const reported = (cj?.variants ?? [])
    .map((v) => v.inventoryQty)
    .filter((q): q is number => typeof q === "number");

  const freight = cj?.freight?.[0];

  return {
    title: product.title,
    category: cj?.categoryName ?? undefined,
    description: cj?.description ?? undefined,
    unitCost: product.unitCost ?? undefined,
    recommendedPrice: product.recommendedPrice ?? undefined,
    netMarginPercent: product.estimatedMargin ?? undefined,
    shippingCost: product.shippingCost ?? undefined,
    shippingDaysMin: freight?.minDays ?? undefined,
    shippingDaysMax: freight?.maxDays ?? undefined,
    totalInventory: reported.length > 0 ? reported.reduce((a, b) => a + b, 0) : undefined,
    competingListings: cj?.listedNum ?? undefined,
    weightGrams: cj?.weightGrams ?? undefined,
    material: cj?.material ?? undefined,
    variantSummary:
      (cj?.variants ?? [])
        .map((v) => v.variantName)
        .filter((n): n is string => Boolean(n))
        .join(", ") || undefined,
  };
}

/**
 * Total AI spend recorded so far, for the settings screen.
 *
 * Returns `null` for cost when no analysis carried a priced model, so an
 * unpriced setup shows token counts rather than a misleading $0.00.
 */
export async function getAiSpendSummary() {
  const [aggregate, priced] = await Promise.all([
    prisma.aiAnalysis.aggregate({
      _count: { id: true },
      _sum: { inputTokens: true, outputTokens: true, cachedInputTokens: true },
    }),
    prisma.aiAnalysis.aggregate({
      _sum: { estimatedCostUsd: true },
      _count: { estimatedCostUsd: true },
      where: { estimatedCostUsd: { not: null } },
    }),
  ]);

  return {
    analyses: aggregate._count.id,
    inputTokens: aggregate._sum.inputTokens ?? 0,
    outputTokens: aggregate._sum.outputTokens ?? 0,
    cachedInputTokens: aggregate._sum.cachedInputTokens ?? 0,
    estimatedCostUsd: priced._count.estimatedCostUsd > 0 ? (priced._sum.estimatedCostUsd ?? 0) : null,
    pricedAnalyses: priced._count.estimatedCostUsd,
  };
}
