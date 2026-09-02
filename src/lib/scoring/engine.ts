import type { EconomicsAssumptions, ProfitResult } from "../economics/calculator";

/**
 * Winning Score engine.
 *
 * Design principles, in priority order:
 *
 *  1. **No invented data.** A component whose inputs are missing returns
 *     `null`. It is dropped from the score and its weight is redistributed
 *     across the components that do have data. It is never scored as zero —
 *     "unknown" and "bad" are different claims, and conflating them is how a
 *     well-sourced product gets buried beneath one with no data at all.
 *
 *  2. **Transparency over sophistication.** Every component returns the inputs
 *     it used and a sentence explaining the result. With no sales history there
 *     is nothing to train on, so a legible weighted model beats a black box
 *     that would only be guessing with extra steps.
 *
 *  3. **Fulfilment realism outranks popularity.** Margin, shipping and
 *     availability together carry more weight than trend and demand, and hard
 *     gates cap the total when a product cannot actually be sold profitably.
 *     A viral product with 4% margins is not an opportunity.
 *
 * The `dataCoverage` figure reports what share of the total weight was backed
 * by real observations, so a 90 built on two signals is visibly weaker than a
 * 75 built on nine.
 */

export const SCORER_VERSION = "transparent-v1";

export type ComponentKey =
  | "demand"
  | "trend"
  | "margin"
  | "appeal"
  | "shipping"
  | "availability"
  | "competition"
  | "saturation"
  | "risk";

/**
 * Component weights. Positive components reward opportunity; `competition`,
 * `saturation` and `risk` are scored so that a *high* value is *good* (low
 * competition scores high), keeping the arithmetic uniform.
 */
export const WEIGHTS: Record<ComponentKey, number> = {
  margin: 0.2,
  demand: 0.15,
  availability: 0.12,
  shipping: 0.12,
  competition: 0.11,
  trend: 0.1,
  appeal: 0.09,
  saturation: 0.06,
  risk: 0.05,
};

export const COMPONENT_LABELS: Record<ComponentKey, string> = {
  demand: "Demand",
  trend: "Trend",
  margin: "Margin",
  appeal: "Product appeal",
  shipping: "Shipping",
  availability: "Availability",
  competition: "Competition",
  saturation: "Saturation",
  risk: "Risk",
};

/** What a high score means for each component, for UI tooltips. */
export const COMPONENT_MEANING: Record<ComponentKey, string> = {
  demand: "Higher means more measured search or category interest.",
  trend: "Higher means interest is growing rather than fading.",
  margin: "Higher means more profit survives after landed cost, fees and advertising.",
  appeal: "Higher means stronger impulse-buy and problem-solving characteristics.",
  shipping: "Higher means cheaper and faster delivery to the target market.",
  availability: "Higher means deeper, more reliable supplier stock.",
  competition: "Higher means fewer established sellers to displace.",
  saturation: "Higher means the product is less worked-over by other dropshippers.",
  risk: "Higher means fewer fragility, compliance or returns concerns.",
};

export interface ComponentResult {
  key: ComponentKey;
  /** 0-100, or null when no data supported a judgement. */
  value: number | null;
  /** Weight actually applied after redistribution. */
  effectiveWeight: number;
  /** Inputs the component consumed, for the audit trail. */
  inputs: Record<string, unknown>;
  /** One sentence explaining the value, or why it is unavailable. */
  explanation: string;
  /** Where the inputs came from. */
  sources: string[];
}

export interface ScoreGate {
  rule: string;
  cap: number;
  reason: string;
}

export interface ScoreResult {
  total: number;
  components: Record<ComponentKey, ComponentResult>;
  /** Share of total weight backed by real data, 0-1. */
  dataCoverage: number;
  confidence: "LOW" | "MEDIUM" | "HIGH";
  /** Caps that were applied, with the reason for each. */
  gatesApplied: ScoreGate[];
  /** Score before gates, for explaining what the caps cost. */
  rawTotal: number;
  scorerVersion: string;
  /** Components excluded for want of data, named so the UI can list them. */
  unavailable: ComponentKey[];
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export interface ScoringInput {
  /** Normalised 0-100 search interest, if a trends provider supplied it. */
  searchInterest?: number;
  /** Percentage change in search interest over the observed window. */
  trendGrowthPercent?: number;
  /** Normalised 0-100 social interest, if available. */
  socialInterest?: number;
  /** Normalised 0-100 category momentum, if available. */
  categoryMomentum?: number;

  /** Sellers already listing this exact CJ product. */
  competingListings?: number;
  /** Competing storefronts found for the keyword, if a provider supplied it. */
  competingStores?: number;

  /** Supplier stock summed across mapped variants. */
  totalInventory?: number;
  /** Variants CJ actually reported stock for. */
  variantsWithStock?: number;
  variantCount?: number;

  /** Cheapest CJ freight quote to the destination, USD. */
  shippingCost?: number;
  shippingDaysMin?: number;
  shippingDaysMax?: number;

  /** Computed economics for the recommended price. */
  profit?: ProfitResult;

  /** Supplier review signal. */
  reviewCount?: number;
  reviewAverage?: number;

  /** Product characteristics, from the catalog record. */
  unitCost?: number;
  recommendedPrice?: number;
  weightGrams?: number;
  categoryName?: string;
  title?: string;

  /**
   * Qualitative 0-100 judgements from the AI analysis step. Present only when
   * that step ran; the score is computed without them otherwise.
   */
  aiImpulseBuy?: number;
  aiProblemSolving?: number;
  aiDifferentiation?: number;
  aiSeasonality?: number;
  aiMarketSize?: number;
  aiRepeatPurchase?: number;
  aiAcquisitionDifficulty?: number;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

/** Map a value onto 0-100 by linear interpolation between two anchors. */
function scale(value: number, worst: number, best: number): number {
  if (worst === best) return 50;
  return clamp(((value - worst) / (best - worst)) * 100);
}

/** Average the defined entries, or null when none are. */
function meanDefined(values: Array<number | undefined>): number | null {
  const present = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0) / present.length;
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

type Scorer = (input: ScoringInput, assumptions: EconomicsAssumptions) => Omit<ComponentResult, "key" | "effectiveWeight">;

const scorers: Record<ComponentKey, Scorer> = {
  /** Measured interest. Deliberately has no fallback: demand is observed or unknown. */
  demand: (input) => {
    const sources: string[] = [];
    if (input.searchInterest !== undefined) sources.push("search interest");
    if (input.socialInterest !== undefined) sources.push("social interest");
    if (input.categoryMomentum !== undefined) sources.push("category momentum");
    if (input.aiMarketSize !== undefined) sources.push("AI market-size estimate");

    const value = meanDefined([
      input.searchInterest,
      input.socialInterest,
      input.categoryMomentum,
      input.aiMarketSize,
    ]);

    if (value === null) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation:
          "No demand signal was available. Connect a search-trend provider to score this component.",
      };
    }

    return {
      value: clamp(value),
      inputs: {
        searchInterest: input.searchInterest,
        socialInterest: input.socialInterest,
        categoryMomentum: input.categoryMomentum,
        aiMarketSize: input.aiMarketSize,
      },
      sources,
      explanation: `Demand scored ${Math.round(value)} from ${sources.join(", ")}.`,
    };
  },

  /** Direction of travel. Growth matters more than level. */
  trend: (input) => {
    if (input.trendGrowthPercent === undefined) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation:
          "No trend history was available. Interest over time requires a connected trends provider.",
      };
    }

    // -50% maps to 0, flat to ~50, +100% and beyond to 100.
    const value = scale(input.trendGrowthPercent, -50, 100);
    const direction =
      input.trendGrowthPercent > 15 ? "rising" : input.trendGrowthPercent < -15 ? "falling" : "flat";

    return {
      value,
      inputs: { trendGrowthPercent: input.trendGrowthPercent },
      sources: ["search trend history"],
      explanation: `Search interest is ${direction} (${input.trendGrowthPercent > 0 ? "+" : ""}${Math.round(
        input.trendGrowthPercent,
      )}% over the observed window).`,
    };
  },

  /**
   * The economics. Scored on net margin after every modelled cost, because
   * gross margin flatters products that advertising cannot actually carry.
   */
  margin: (input, assumptions) => {
    if (!input.profit) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "Supplier cost was unavailable, so margin could not be computed.",
      };
    }

    const net = input.profit.netMarginPercent;
    // 0% maps to 0, the minimum acceptable margin sits at ~40, 40%+ scores full.
    const value = net <= 0 ? 0 : scale(net, 0, 40);

    const belowMinimum = net < assumptions.minAcceptableMargin;
    return {
      value,
      inputs: {
        netMarginPercent: net,
        grossMarginPercent: input.profit.grossMarginPercent,
        netProfit: input.profit.netProfit,
        landedCost: input.profit.landedCost,
        shippingIncluded: input.profit.complete,
      },
      sources: ["CJ cost", input.profit.complete ? "CJ freight quote" : "cost only (no freight quote)"],
      explanation: belowMinimum
        ? `Net margin of ${net.toFixed(1)}% is below the ${assumptions.minAcceptableMargin}% floor after fees and the advertising allowance.`
        : `Net margin of ${net.toFixed(1)}% (${input.profit.netProfit.toFixed(2)} per order) survives fees and the advertising allowance.`,
    };
  },

  /**
   * Product characteristics that drive cold-traffic conversion. Blends AI
   * judgements with a price-band heuristic, since impulse purchasing is
   * strongly tied to absolute price.
   */
  appeal: (input) => {
    const sources: string[] = [];
    const parts: number[] = [];

    const aiParts = meanDefined([input.aiImpulseBuy, input.aiProblemSolving, input.aiDifferentiation]);
    if (aiParts !== null) {
      parts.push(aiParts);
      sources.push("AI product assessment");
    }

    // Impulse-buy price band: strongest roughly $15-$50, weaker at the extremes.
    if (input.recommendedPrice !== undefined) {
      const p = input.recommendedPrice;
      const priceScore = p < 10 ? 55 : p <= 50 ? 90 : p <= 80 ? 65 : p <= 120 ? 45 : 25;
      parts.push(priceScore);
      sources.push("price band");
    }

    if (input.reviewAverage !== undefined && input.reviewCount !== undefined && input.reviewCount > 0) {
      // 5-star scale to 0-100, damped when few reviews back it.
      const confidence = Math.min(1, input.reviewCount / 20);
      parts.push(50 + (input.reviewAverage / 5) * 50 * confidence);
      sources.push(`${input.reviewCount} supplier reviews`);
    }

    if (parts.length === 0) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "No appeal signals were available — this needs either a price or an AI assessment.",
      };
    }

    const value = clamp(parts.reduce((a, b) => a + b, 0) / parts.length);
    return {
      value,
      inputs: {
        aiImpulseBuy: input.aiImpulseBuy,
        aiProblemSolving: input.aiProblemSolving,
        aiDifferentiation: input.aiDifferentiation,
        recommendedPrice: input.recommendedPrice,
        reviewAverage: input.reviewAverage,
        reviewCount: input.reviewCount,
      },
      sources,
      explanation: `Product appeal scored ${Math.round(value)} from ${sources.join(", ")}.`,
    };
  },

  /** Delivery speed and cost, weighted toward speed. */
  shipping: (input) => {
    const parts: number[] = [];
    const sources: string[] = [];

    if (input.shippingCost !== undefined) {
      // Free maps to 100, $15 or more to 0.
      parts.push(scale(input.shippingCost, 15, 0));
      sources.push("CJ freight quote");
    }

    if (input.shippingDaysMax !== undefined) {
      // 5 days or fewer maps to 100, 30+ days to 0.
      parts.push(scale(input.shippingDaysMax, 30, 5));
      sources.push("quoted delivery window");
    }

    if (parts.length === 0) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation:
          "CJ returned no freight quote for the destination, so shipping could not be assessed.",
      };
    }

    const value = clamp(parts.reduce((a, b) => a + b, 0) / parts.length);
    const days =
      input.shippingDaysMin !== undefined && input.shippingDaysMax !== undefined
        ? `${input.shippingDaysMin}-${input.shippingDaysMax} days`
        : "an unstated window";

    return {
      value,
      inputs: {
        shippingCost: input.shippingCost,
        shippingDaysMin: input.shippingDaysMin,
        shippingDaysMax: input.shippingDaysMax,
      },
      sources,
      explanation: `Cheapest quoted route costs ${
        input.shippingCost !== undefined ? `$${input.shippingCost.toFixed(2)}` : "an unquoted amount"
      } over ${days}.`,
    };
  },

  /** Supplier stock depth and breadth across variants. */
  availability: (input) => {
    if (input.totalInventory === undefined) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "CJ did not report stock levels for this product.",
      };
    }

    // Depth: 0 units maps to 0, 500+ to 100.
    const depth = scale(input.totalInventory, 0, 500);

    // Breadth: penalise a product where most variants are unstocked, since
    // those become dead options on the storefront.
    const breadth =
      input.variantCount && input.variantsWithStock !== undefined
        ? (input.variantsWithStock / input.variantCount) * 100
        : undefined;

    const value = breadth === undefined ? depth : clamp(depth * 0.6 + breadth * 0.4);

    return {
      value,
      inputs: {
        totalInventory: input.totalInventory,
        variantsWithStock: input.variantsWithStock,
        variantCount: input.variantCount,
      },
      sources: ["CJ inventory"],
      explanation:
        input.totalInventory === 0
          ? "CJ reports no sellable stock for this product."
          : `CJ holds ${input.totalInventory} units${
              breadth !== undefined ? ` across ${input.variantsWithStock}/${input.variantCount} variants` : ""
            }.`,
    };
  },

  /** How crowded the market is. Scored so that low competition scores high. */
  competition: (input) => {
    const parts: number[] = [];
    const sources: string[] = [];

    if (input.competingStores !== undefined) {
      // Under 5 competing stores maps to 100, 200+ to 0.
      parts.push(scale(input.competingStores, 200, 5));
      sources.push("competing storefronts");
    }

    if (input.competingListings !== undefined) {
      // CJ's own listing count is a decent proxy for dropshipper saturation.
      parts.push(scale(input.competingListings, 500, 0));
      sources.push("CJ listing count");
    }

    if (parts.length === 0) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "No competition data was available for this product.",
      };
    }

    const value = clamp(parts.reduce((a, b) => a + b, 0) / parts.length);
    return {
      value,
      inputs: { competingStores: input.competingStores, competingListings: input.competingListings },
      sources,
      explanation:
        value > 65
          ? "Relatively few sellers are competing on this product."
          : value > 35
            ? "A moderate field of competing sellers."
            : "Heavily contested — many sellers already list this product.",
    };
  },

  /**
   * How worked-over the product is by other dropshippers specifically.
   * Distinct from competition: a product can have few storefronts but be
   * listed by hundreds of CJ sellers about to flood the market.
   */
  saturation: (input) => {
    if (input.competingListings === undefined) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "CJ did not report how many sellers have listed this product.",
      };
    }

    const value = scale(input.competingListings, 1000, 0);
    return {
      value,
      inputs: { competingListings: input.competingListings },
      sources: ["CJ listing count"],
      explanation: `${input.competingListings} sellers have listed this product on CJ.`,
    };
  },

  /** Fragility, returns and acquisition difficulty. High score = low risk. */
  risk: (input) => {
    const parts: number[] = [];
    const sources: string[] = [];

    if (input.aiAcquisitionDifficulty !== undefined) {
      // Inverted: high difficulty is high risk.
      parts.push(100 - input.aiAcquisitionDifficulty);
      sources.push("AI acquisition-difficulty estimate");
    }

    if (input.weightGrams !== undefined) {
      // Heavy items carry freight and damage risk; 100g or less maps to 100,
      // 2kg+ to 0.
      parts.push(scale(input.weightGrams, 2000, 100));
      sources.push("product weight");
    }

    if (input.shippingDaysMax !== undefined) {
      // Long transit drives chargebacks and "where is my order" contacts.
      parts.push(scale(input.shippingDaysMax, 40, 7));
      sources.push("delivery window");
    }

    if (parts.length === 0) {
      return {
        value: null,
        inputs: {},
        sources: [],
        explanation: "Not enough information to assess risk.",
      };
    }

    const value = clamp(parts.reduce((a, b) => a + b, 0) / parts.length);
    return {
      value,
      inputs: {
        weightGrams: input.weightGrams,
        shippingDaysMax: input.shippingDaysMax,
        aiAcquisitionDifficulty: input.aiAcquisitionDifficulty,
      },
      sources,
      explanation:
        value > 65
          ? "Low operational risk: light, reasonably quick to deliver."
          : value > 35
            ? "Moderate risk from weight or delivery time."
            : "Elevated risk — heavy, slow to deliver, or hard to acquire customers for.",
    };
  },
};

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

/**
 * Hard caps applied after weighting.
 *
 * These encode the principle that fulfilment reality beats popularity: a
 * product that cannot be shipped, stocked or sold at a profit is not a good
 * opportunity no matter how well it trends. Caps are visible and explained
 * rather than folded silently into the weights.
 */
function applyGates(rawTotal: number, input: ScoringInput, assumptions: EconomicsAssumptions): { total: number; gates: ScoreGate[] } {
  const gates: ScoreGate[] = [];
  let total = rawTotal;

  const cap = (limit: number, rule: string, reason: string) => {
    if (total > limit) {
      gates.push({ rule, cap: limit, reason });
      total = limit;
    }
  };

  if (input.profit) {
    const net = input.profit.netMarginPercent;
    if (net <= 0) {
      cap(25, "Negative net margin", "The product loses money at the recommended price under current assumptions.");
    } else if (net < assumptions.minAcceptableMargin) {
      cap(
        55,
        `Net margin below ${assumptions.minAcceptableMargin}%`,
        `Net margin of ${net.toFixed(1)}% leaves too little room for the product to be worth testing.`,
      );
    }
  }

  if (input.totalInventory !== undefined && input.totalInventory === 0) {
    cap(20, "No supplier stock", "CJ reports zero sellable units, so this cannot be fulfilled today.");
  } else if (input.totalInventory !== undefined && input.totalInventory < 20) {
    cap(60, "Very low supplier stock", `Only ${input.totalInventory} units are available; stock would run out quickly.`);
  }

  if (input.shippingDaysMax !== undefined && input.shippingDaysMax > 30) {
    cap(
      60,
      "Delivery exceeds 30 days",
      `A ${input.shippingDaysMax}-day delivery window drives refunds and chargebacks.`,
    );
  }

  return { total, gates };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Components whose absence matters more than their weight suggests.
 *
 * Coverage alone is a poor confidence signal: a product missing both demand
 * signals loses only 25% of the weight, which by weight alone still reads as
 * "high confidence" — while in substance we have no evidence at all that
 * anyone wants the thing. Worse, weight redistribution means such a product
 * can outrank one with *measured but mediocre* demand, because it has nothing
 * to drag it down. The score is right to work that way; the confidence label
 * is what has to carry the caveat.
 *
 * So a missing core component caps confidence regardless of coverage.
 */
const CORE_COMPONENTS: ComponentKey[] = ["demand", "margin", "availability"];

export function gradeConfidence(
  dataCoverage: number,
  components: Record<ComponentKey, ComponentResult>,
): ScoreResult["confidence"] {
  const missingCore = CORE_COMPONENTS.filter((key) => components[key]?.value === null);

  // No idea whether anyone wants it, what it earns, or whether it can ship.
  if (missingCore.length >= 2) return "LOW";
  if (missingCore.length === 1) return dataCoverage >= 0.6 ? "MEDIUM" : "LOW";

  if (dataCoverage >= 0.85) return "HIGH";
  if (dataCoverage >= 0.55) return "MEDIUM";
  return "LOW";
}

export function scoreProduct(input: ScoringInput, assumptions: EconomicsAssumptions): ScoreResult {
  const keys = Object.keys(WEIGHTS) as ComponentKey[];

  // 1. Run every component.
  const raw = keys.map((key) => ({ key, ...scorers[key](input, assumptions) }));

  // 2. Redistribute the weight of unavailable components across the rest, so
  //    missing data widens the error bars rather than dragging the score down.
  const availableWeight = raw
    .filter((r) => r.value !== null)
    .reduce((sum, r) => sum + WEIGHTS[r.key], 0);

  const totalWeight = keys.reduce((sum, k) => sum + WEIGHTS[k], 0);
  const dataCoverage = totalWeight > 0 ? availableWeight / totalWeight : 0;

  const components = {} as Record<ComponentKey, ComponentResult>;
  let rawTotal = 0;

  for (const result of raw) {
    const effectiveWeight = result.value === null || availableWeight === 0 ? 0 : WEIGHTS[result.key] / availableWeight;
    components[result.key] = { ...result, effectiveWeight };
    if (result.value !== null) rawTotal += result.value * effectiveWeight;
  }

  rawTotal = Math.round(rawTotal * 10) / 10;

  // 3. Apply the hard gates.
  const { total, gates } = applyGates(rawTotal, input, assumptions);

  // 4. Confidence reflects how much of the score rests on real observations,
  //    and — just as importantly — *which* observations are missing.
  const confidence = gradeConfidence(dataCoverage, components);

  return {
    total: availableWeight === 0 ? 0 : Math.round(total * 10) / 10,
    components,
    dataCoverage: Math.round(dataCoverage * 1000) / 1000,
    confidence,
    gatesApplied: gates,
    rawTotal,
    scorerVersion: SCORER_VERSION,
    unavailable: raw.filter((r) => r.value === null).map((r) => r.key),
  };
}

/** Band a score for display. */
export function scoreBand(total: number): { label: string; tone: "good" | "warn" | "bad" | "neutral" } {
  if (total >= 80) return { label: "Strong opportunity", tone: "good" };
  if (total >= 65) return { label: "Worth testing", tone: "good" };
  if (total >= 50) return { label: "Marginal", tone: "warn" };
  if (total >= 35) return { label: "Weak", tone: "warn" };
  return { label: "Poor fit", tone: "bad" };
}
