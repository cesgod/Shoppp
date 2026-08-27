import { describe, expect, it } from "vitest";
import { DEFAULT_ASSUMPTIONS, calculateProfit, suggestPrice } from "./calculator";

describe("suggestPrice", () => {
  it("applies the markup and never prices below the target", () => {
    const price = suggestPrice(10, 3);
    expect(price).toBeGreaterThanOrEqual(30);
  });

  it("returns zero for a zero cost rather than a nonsense price", () => {
    expect(suggestPrice(0, 3)).toBe(0);
  });
});

describe("calculateProfit", () => {
  it("subtracts every modelled cost from the selling price", () => {
    const result = calculateProfit({ unitCost: 8, shippingCost: 3 }, DEFAULT_ASSUMPTIONS);

    expect(result.landedCost).toBe(11);
    expect(result.grossProfit).toBeCloseTo(result.sellingPrice - 11, 2);
    // Net must be strictly below gross once fees and ads are applied.
    expect(result.netProfit).toBeLessThan(result.grossProfit);
  });

  it("reconciles: the breakdown lines sum to the net profit", () => {
    const result = calculateProfit({ unitCost: 8, shippingCost: 3 }, DEFAULT_ASSUMPTIONS);
    const sum = result.lines.reduce((acc, line) => acc + line.amount, 0);
    expect(sum).toBeCloseTo(result.netProfit, 2);
  });

  it("flags missing shipping instead of assuming it is free", () => {
    const result = calculateProfit({ unitCost: 8 }, DEFAULT_ASSUMPTIONS);

    expect(result.complete).toBe(false);
    expect(result.warnings.join(" ")).toMatch(/shipping/i);
    // The shipping line must still appear, marked unavailable.
    const line = result.lines.find((l) => l.label === "Shipping");
    expect(line?.basis).toMatch(/unavailable/i);
  });

  it("computes a break-even price where net profit is actually zero", () => {
    const assumptions = DEFAULT_ASSUMPTIONS;
    const first = calculateProfit({ unitCost: 8, shippingCost: 3 }, assumptions);

    // Selling at exactly break-even should yield ~zero net profit.
    const atBreakEven = calculateProfit(
      { unitCost: 8, shippingCost: 3, sellingPrice: first.breakEvenPrice },
      assumptions,
    );
    expect(Math.abs(atBreakEven.netProfit)).toBeLessThan(0.05);
  });

  it("reports an unreachable break-even when percentage costs consume the order", () => {
    const result = calculateProfit(
      { unitCost: 5, shippingCost: 2 },
      { ...DEFAULT_ASSUMPTIONS, adCostPercent: 95, paymentFeePercent: 5, refundAllowancePercent: 3 },
    );

    expect(result.breakEvenPrice).toBe(Number.POSITIVE_INFINITY);
    expect(result.warnings.join(" ")).toMatch(/breaks even/i);
  });

  it("caps max ad spend at the headroom left after other costs", () => {
    const result = calculateProfit({ unitCost: 8, shippingCost: 3 }, DEFAULT_ASSUMPTIONS);

    // Spending exactly the maximum should leave roughly nothing.
    const remaining =
      result.sellingPrice -
      result.landedCost -
      result.sellingPrice * (DEFAULT_ASSUMPTIONS.paymentFeePercent / 100) -
      DEFAULT_ASSUMPTIONS.paymentFeeFixed -
      result.sellingPrice * (DEFAULT_ASSUMPTIONS.refundAllowancePercent / 100);

    expect(result.maxAdSpendPerOrder).toBeCloseTo(remaining, 1);
    expect(result.maxAdSpendPerOrder).toBeGreaterThanOrEqual(0);
  });

  it("keeps every assumption visible on the result", () => {
    const result = calculateProfit({ unitCost: 8, shippingCost: 3 }, DEFAULT_ASSUMPTIONS);
    expect(result.assumptions).toEqual(DEFAULT_ASSUMPTIONS);
    // Each cost line must say where it came from.
    for (const line of result.lines) expect(line.basis.length).toBeGreaterThan(3);
  });
});
