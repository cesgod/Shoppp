import { prisma } from "./db";
import { DEFAULT_ASSUMPTIONS, type EconomicsAssumptions } from "./economics/calculator";

/**
 * Economics assumptions, persisted so the operator can tune them once and have
 * every score and profit figure recomputed against the same basis.
 */

export async function getAssumptions(): Promise<EconomicsAssumptions> {
  const row = await prisma.economicsSettings.findUnique({ where: { id: "default" } });
  if (!row) return DEFAULT_ASSUMPTIONS;

  return {
    targetMarkup: row.targetMarkup,
    paymentFeePercent: row.paymentFeePercent,
    paymentFeeFixed: row.paymentFeeFixed,
    platformFeePercent: row.platformFeePercent,
    adCostPercent: row.adCostPercent,
    refundAllowancePercent: row.refundAllowancePercent,
    minAcceptableMargin: row.minAcceptableMargin,
    destinationCountry: row.destinationCountry,
    displayCurrency: row.displayCurrency,
  };
}

export async function saveAssumptions(next: Partial<EconomicsAssumptions>): Promise<EconomicsAssumptions> {
  const current = await getAssumptions();
  const merged = { ...current, ...next };

  await prisma.economicsSettings.upsert({
    where: { id: "default" },
    create: { id: "default", ...merged },
    update: merged,
  });

  return merged;
}
