import { describe, expect, it } from "vitest";
import { scoreProduct, WEIGHTS, type ScoringInput } from "./engine";
import { DEFAULT_ASSUMPTIONS, calculateProfit } from "../economics/calculator";

const assumptions = DEFAULT_ASSUMPTIONS;

/** A product with healthy economics, used as the baseline for comparisons. */
function healthyInput(overrides: Partial<ScoringInput> = {}): ScoringInput {
  const profit = calculateProfit({ unitCost: 8, shippingCost: 3 }, assumptions);
  return {
    profit,
    unitCost: 8,
    shippingCost: 3,
    recommendedPrice: profit.recommendedPrice,
    totalInventory: 800,
    variantCount: 4,
    variantsWithStock: 4,
    shippingDaysMin: 6,
    shippingDaysMax: 10,
    weightGrams: 250,
    searchInterest: 70,
    trendGrowthPercent: 25,
    competingListings: 40,
    competingStores: 20,
    ...overrides,
  };
}

describe("scoreProduct", () => {
  it("omits components with no data instead of scoring them zero", () => {
    // Only economics available: every signal-based component should be null.
    const profit = calculateProfit({ unitCost: 5, shippingCost: 2 }, assumptions);
    const result = scoreProduct({ profit, recommendedPrice: profit.recommendedPrice }, assumptions);

    expect(result.components.demand.value).toBeNull();
    expect(result.components.trend.value).toBeNull();
    expect(result.unavailable).toContain("demand");
    expect(result.unavailable).toContain("trend");

    // A null component must contribute no weight at all.
    expect(result.components.demand.effectiveWeight).toBe(0);
    expect(result.dataCoverage).toBeLessThan(1);
  });

  it("redistributes weight so effective weights of available components sum to 1", () => {
    const result = scoreProduct(healthyInput(), assumptions);
    const sum = Object.values(result.components).reduce((acc, c) => acc + c.effectiveWeight, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it("does not penalise a product merely for having fewer signals", () => {
    // Same underlying quality, but one product has an extra strong signal and
    // the other simply lacks the data. The sparse one should not score lower
    // purely because the datum is missing.
    const full = scoreProduct(healthyInput({ socialInterest: 70 }), assumptions);
    const sparse = scoreProduct(healthyInput({ socialInterest: undefined }), assumptions);

    expect(Math.abs(full.total - sparse.total)).toBeLessThan(3);
    // But confidence should reflect the difference in evidence.
    expect(sparse.dataCoverage).toBeLessThanOrEqual(full.dataCoverage);
  });

  it("reports zero rather than throwing when nothing at all is known", () => {
    const result = scoreProduct({}, assumptions);
    expect(result.total).toBe(0);
    expect(result.dataCoverage).toBe(0);
    expect(result.confidence).toBe("LOW");
    expect(result.unavailable).toHaveLength(Object.keys(WEIGHTS).length);
  });

  it("caps a product that cannot be fulfilled, however well it trends", () => {
    // The core principle: viral but unsellable must not rank highly.
    const viral = healthyInput({
      searchInterest: 100,
      trendGrowthPercent: 300,
      socialInterest: 100,
      categoryMomentum: 100,
      totalInventory: 0,
    });

    const result = scoreProduct(viral, assumptions);
    expect(result.total).toBeLessThanOrEqual(20);
    expect(result.gatesApplied.some((g) => g.rule === "No supplier stock")).toBe(true);
    // The gate should visibly cost the product something.
    expect(result.rawTotal).toBeGreaterThan(result.total);
  });

  it("caps a high-demand product whose margin is negative", () => {
    // Cost exceeds any sane price: the calculator will produce a negative net.
    const profit = calculateProfit({ unitCost: 40, shippingCost: 20, sellingPrice: 45 }, assumptions);
    const result = scoreProduct(
      healthyInput({ profit, unitCost: 40, shippingCost: 20, recommendedPrice: 45, searchInterest: 95 }),
      assumptions,
    );

    expect(profit.netProfit).toBeLessThan(0);
    expect(result.total).toBeLessThanOrEqual(25);
    expect(result.gatesApplied.some((g) => g.rule === "Negative net margin")).toBe(true);
  });

  it("prefers solid economics over raw popularity", () => {
    // This is the ranking principle from the spec, expressed as a test.
    const popularButThin = healthyInput({
      searchInterest: 100,
      trendGrowthPercent: 200,
      profit: calculateProfit({ unitCost: 22, shippingCost: 9 }, { ...assumptions, targetMarkup: 1.25 }),
      recommendedPrice: 38.99,
    });

    const modestButStrong = healthyInput({
      searchInterest: 55,
      trendGrowthPercent: 20,
      profit: calculateProfit({ unitCost: 6, shippingCost: 2 }, assumptions),
      recommendedPrice: 23.99,
      competingListings: 15,
      competingStores: 8,
    });

    const a = scoreProduct(popularButThin, assumptions);
    const b = scoreProduct(modestButStrong, assumptions);
    expect(b.total).toBeGreaterThan(a.total);
  });

  it("does not claim high confidence when demand was never measured", () => {
    // Regression: coverage alone put this at exactly 0.75 and reported HIGH,
    // even though both demand signals were absent — meaning there was no
    // evidence at all that anyone wants the product. Weight redistribution
    // also lets such a product outrank one with measured mediocre demand, so
    // the confidence label is what has to carry the caveat.
    const noDemandSignal = scoreProduct(
      healthyInput({ searchInterest: undefined, trendGrowthPercent: undefined }),
      assumptions,
    );

    expect(noDemandSignal.components.demand.value).toBeNull();
    expect(noDemandSignal.confidence).not.toBe("HIGH");
  });

  it("drops to low confidence when two core components are unmeasured", () => {
    // No demand and no supplier stock: nothing is known about either whether
    // anyone wants it or whether it can be shipped.
    const result = scoreProduct(
      healthyInput({ searchInterest: undefined, trendGrowthPercent: undefined, totalInventory: undefined }),
      assumptions,
    );

    expect(result.confidence).toBe("LOW");
  });

  it("still reports high confidence when only a peripheral component is missing", () => {
    // Saturation carries little weight and little meaning on its own; losing
    // it should not read the same as losing demand.
    const result = scoreProduct(healthyInput({ competingListings: undefined }), assumptions);
    expect(result.confidence).toBe("HIGH");
  });

  it("grades confidence by how much evidence backs the score", () => {
    const rich = scoreProduct(
      healthyInput({ socialInterest: 60, categoryMomentum: 65, aiImpulseBuy: 80, aiAcquisitionDifficulty: 30 }),
      assumptions,
    );
    const thin = scoreProduct({ totalInventory: 100 }, assumptions);

    expect(rich.confidence).toBe("HIGH");
    expect(thin.confidence).toBe("LOW");
  });

  it("explains every component it scores", () => {
    const result = scoreProduct(healthyInput(), assumptions);
    for (const component of Object.values(result.components)) {
      expect(component.explanation.length).toBeGreaterThan(10);
      if (component.value !== null) expect(component.sources.length).toBeGreaterThan(0);
    }
  });
});
