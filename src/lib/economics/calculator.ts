/**
 * Profit calculator.
 *
 * Every figure here is an estimate built from stated assumptions, and the
 * assumptions travel with the result so the UI can show them next to the
 * number. Nothing in this module predicts sales; it answers "if this sells at
 * this price, what is left over?" — which is a different and answerable
 * question.
 */

export interface EconomicsAssumptions {
  /** Retail multiple applied to landed cost when recommending a price. */
  targetMarkup: number;
  paymentFeePercent: number;
  paymentFeeFixed: number;
  platformFeePercent: number;
  /** Planning allowance for customer acquisition, as a share of price. */
  adCostPercent: number;
  refundAllowancePercent: number;
  minAcceptableMargin: number;
  destinationCountry: string;
  displayCurrency: string;
}

export const DEFAULT_ASSUMPTIONS: EconomicsAssumptions = {
  targetMarkup: 3.0,
  paymentFeePercent: 2.9,
  paymentFeeFixed: 0.3,
  platformFeePercent: 0,
  adCostPercent: 30,
  refundAllowancePercent: 2,
  minAcceptableMargin: 15,
  destinationCountry: "US",
  displayCurrency: "USD",
};

export interface CostInputs {
  /** Supplier unit cost in USD. Required — without it there is no calculation. */
  unitCost: number;
  /** Shipping cost in USD. `undefined` means CJ quoted nothing for this route. */
  shippingCost?: number;
  /** Selling price. When omitted, the recommended price is used. */
  sellingPrice?: number;
}

export interface ProfitBreakdownLine {
  label: string;
  amount: number;
  /** How this line was derived, shown in the UI beside the number. */
  basis: string;
  kind: "revenue" | "cost";
}

export interface ProfitResult {
  sellingPrice: number;
  recommendedPrice: number;

  landedCost: number;
  grossProfit: number;
  grossMarginPercent: number;

  netProfit: number;
  netMarginPercent: number;

  /** Price at which net profit reaches zero under these assumptions. */
  breakEvenPrice: number;
  /** Most that can be spent acquiring one order before profit disappears. */
  maxAdSpendPerOrder: number;

  lines: ProfitBreakdownLine[];
  assumptions: EconomicsAssumptions;

  /** Set when shipping was unavailable and excluded from the calculation. */
  warnings: string[];
  /** True when every input was real; false when something was missing. */
  complete: boolean;
}

/** Round to cents, avoiding float drift in displayed totals. */
function money(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Price ending in .99 just below the target multiple — the conventional
 * charm-price used across ecommerce. Purely a presentation convention, not a
 * claim about conversion.
 */
export function suggestPrice(landedCost: number, markup: number): number {
  const target = landedCost * markup;
  if (target <= 0) return 0;

  const candidate = Math.max(0, Math.ceil(target) - 0.01);
  // Never let charm-rounding push the price below the raw target.
  return candidate < target ? money(Math.floor(target) + 0.99) : money(candidate);
}

export function calculateProfit(inputs: CostInputs, assumptions: EconomicsAssumptions): ProfitResult {
  const warnings: string[] = [];

  const shipping = inputs.shippingCost;
  if (shipping === undefined) {
    warnings.push(
      "No shipping quote was available for this route, so freight is excluded. The real margin will be lower.",
    );
  }

  const landedCost = money(inputs.unitCost + (shipping ?? 0));
  const recommendedPrice = suggestPrice(landedCost, assumptions.targetMarkup);
  const sellingPrice = money(inputs.sellingPrice ?? recommendedPrice);

  // Percentage-based costs scale with price; fixed costs do not.
  const paymentFee = money(sellingPrice * (assumptions.paymentFeePercent / 100) + assumptions.paymentFeeFixed);
  const platformFee = money(sellingPrice * (assumptions.platformFeePercent / 100));
  const adCost = money(sellingPrice * (assumptions.adCostPercent / 100));
  const refundAllowance = money(sellingPrice * (assumptions.refundAllowancePercent / 100));

  const grossProfit = money(sellingPrice - landedCost);
  const netProfit = money(grossProfit - paymentFee - platformFee - adCost - refundAllowance);

  const grossMarginPercent = sellingPrice > 0 ? money((grossProfit / sellingPrice) * 100) : 0;
  const netMarginPercent = sellingPrice > 0 ? money((netProfit / sellingPrice) * 100) : 0;

  // Break-even: solve for price where net profit is zero.
  //   P - landed - (P*payPct + payFixed) - P*platPct - P*adPct - P*refundPct = 0
  //   P * (1 - payPct - platPct - adPct - refundPct) = landed + payFixed
  const variableRate =
    assumptions.paymentFeePercent / 100 +
    assumptions.platformFeePercent / 100 +
    assumptions.adCostPercent / 100 +
    assumptions.refundAllowancePercent / 100;

  // A variable rate at or above 1 means percentage costs consume the whole
  // order; no price breaks even and the assumptions themselves are the problem.
  const breakEvenPrice =
    variableRate >= 1 ? Number.POSITIVE_INFINITY : money((landedCost + assumptions.paymentFeeFixed) / (1 - variableRate));

  if (variableRate >= 1) {
    warnings.push(
      "Percentage-based costs total 100% or more of the selling price, so no price breaks even. Lower the advertising assumption.",
    );
  }

  // Headroom for acquisition once every other cost is met.
  const maxAdSpendPerOrder = money(
    Math.max(0, sellingPrice - landedCost - paymentFee - platformFee - refundAllowance),
  );

  const lines: ProfitBreakdownLine[] = [
    { label: "Selling price", amount: sellingPrice, basis: "Recommended retail price", kind: "revenue" },
    { label: "Supplier cost", amount: -money(inputs.unitCost), basis: "CJ variant cost", kind: "cost" },
    {
      label: "Shipping",
      amount: -money(shipping ?? 0),
      basis:
        shipping === undefined
          ? "Unavailable — no CJ freight quote for this destination"
          : `CJ freight to ${assumptions.destinationCountry}`,
      kind: "cost",
    },
    {
      label: "Payment fees",
      amount: -paymentFee,
      basis: `${assumptions.paymentFeePercent}% + ${assumptions.paymentFeeFixed.toFixed(2)} per order`,
      kind: "cost",
    },
    ...(assumptions.platformFeePercent > 0
      ? [
          {
            label: "Platform fees",
            amount: -platformFee,
            basis: `${assumptions.platformFeePercent}% of order value`,
            kind: "cost" as const,
          },
        ]
      : []),
    {
      label: "Advertising allowance",
      amount: -adCost,
      basis: `Assumed ${assumptions.adCostPercent}% of price — a planning figure, not a measured CPA`,
      kind: "cost",
    },
    {
      label: "Refund allowance",
      amount: -refundAllowance,
      basis: `Assumed ${assumptions.refundAllowancePercent}% of price`,
      kind: "cost",
    },
  ];

  return {
    sellingPrice,
    recommendedPrice,
    landedCost,
    grossProfit,
    grossMarginPercent,
    netProfit,
    netMarginPercent,
    breakEvenPrice,
    maxAdSpendPerOrder,
    lines,
    assumptions,
    warnings,
    complete: shipping !== undefined,
  };
}
