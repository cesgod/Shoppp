import type { SignalKind } from "../enums";

/**
 * Market-signal provider contract.
 *
 * The central rule: a provider returns an observation or it returns
 * `unavailable` with a reason. There is no third option, and in particular no
 * "estimated" or "default" value. Downstream, an unavailable signal removes its
 * component from the score rather than scoring it badly, so silence is honest
 * and costs a product nothing.
 *
 * Adding a provider means implementing this interface and registering it — no
 * changes to the scorer or the pipeline are required.
 */

export interface SignalObservation {
  kind: SignalKind;
  /** Normalised to 0-100 so components can combine signals from any provider. */
  value: number;
  /** Provider's own confidence in this observation, 0-1. */
  confidence: number;
  /** Pre-normalisation value, kept for the audit trail. */
  rawValue?: string;
  unit?: string;
}

export interface TrendSeriesPoint {
  periodStart: Date;
  /** Normalised interest, 0-100. */
  value: number;
}

export interface SignalSuccess {
  available: true;
  provider: string;
  observations: SignalObservation[];
  /** Interest over time, when the provider supplies a series. */
  series?: TrendSeriesPoint[];
  /** Percentage change across the series window. */
  growthPercent?: number;
}

export interface SignalUnavailable {
  available: false;
  provider: string;
  /** Why there is no data — shown in the UI beside the empty component. */
  reason: string;
  /** True when configuration would fix it, false when the data simply is not there. */
  fixable: boolean;
}

export type SignalResult = SignalSuccess | SignalUnavailable;

export interface SignalQuery {
  /** Search phrase to research, derived from the product title. */
  keyword: string;
  /** Market to research in, as an ISO country code. */
  countryCode?: string;
  category?: string;
}

export interface SignalProvider {
  id: string;
  label: string;
  /** Signal kinds this provider can supply. */
  supplies: SignalKind[];
  /** Whether credentials are present. Checked before every call. */
  isConfigured(): boolean;
  /** What the operator must set to enable it. */
  requires: string[];
  fetch(query: SignalQuery, onRequest?: () => void): Promise<SignalResult>;
}

/**
 * Compute percentage change across a series, comparing the most recent third
 * against the earliest third. Thirds rather than endpoints, because single
 * data points at either end are noisy enough to invert the sign of the trend.
 */
export function growthFromSeries(series: TrendSeriesPoint[]): number | undefined {
  if (series.length < 6) return undefined;

  const sorted = [...series].sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  const window = Math.floor(sorted.length / 3);

  const mean = (points: TrendSeriesPoint[]) =>
    points.reduce((sum, p) => sum + p.value, 0) / Math.max(1, points.length);

  const early = mean(sorted.slice(0, window));
  const recent = mean(sorted.slice(-window));

  // An early mean of zero makes percentage change undefined rather than infinite.
  if (early <= 0) return recent > 0 ? 100 : undefined;
  return ((recent - early) / early) * 100;
}

/**
 * Turn a product title into a searchable phrase.
 *
 * Supplier titles are keyword-stuffed ("2024 New Portable Mini USB Blender
 * Juicer Cup For Home Travel Fruit"), which returns nothing useful from a
 * trends API. This strips the noise down to the head term.
 */
export function toResearchKeyword(title: string): string {
  const NOISE = new Set([
    "new", "hot", "sale", "free", "shipping", "dropshipping", "wholesale", "high", "quality",
    "fashion", "style", "for", "with", "and", "the", "a", "an", "of", "in", "on", "to",
    "multifunctional", "portable", "professional", "custom", "logo", "pcs", "set", "pack",
    "creative", "home", "travel", "outdoor", "gift", "gifts", "best", "top", "premium",
  ]);

  const words = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    // Drop years and bare quantities.
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !NOISE.has(w) && !/^\d+$/.test(w));

  // Three words is the sweet spot: specific enough to be the right product,
  // broad enough that a trends API has data on it.
  return words.slice(0, 3).join(" ") || title.slice(0, 40);
}
