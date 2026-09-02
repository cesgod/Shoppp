import { prisma, parseJson } from "./db";
import type { ProductStatus } from "./enums";

/**
 * Read models for the dashboard.
 *
 * Shelves are defined here rather than in the page so their definitions stay
 * comparable — "high margin" and "low competition" should mean the same thing
 * everywhere they appear.
 */

export interface ProductSummary {
  id: string;
  title: string;
  status: string;
  imageUrl: string | null;
  latestScore: number | null;
  scoreDelta: number | null;
  confidence: string | null;
  unitCost: number | null;
  shippingCost: number | null;
  recommendedPrice: number | null;
  estimatedProfit: number | null;
  estimatedMargin: number | null;
  outOfStock: boolean;
  alert: string | null;
  totalInventory: number | null;
  cjProductId: string | null;
  shopifyProductId: string | null;
  category: string | null;
  updatedAt: Date;
}

const summarySelect = {
  id: true,
  title: true,
  status: true,
  imageUrl: true,
  latestScore: true,
  scoreDelta: true,
  unitCost: true,
  shippingCost: true,
  recommendedPrice: true,
  estimatedProfit: true,
  estimatedMargin: true,
  outOfStock: true,
  alert: true,
  category: true,
  updatedAt: true,
  cjProduct: { select: { cjProductId: true, variants: { select: { inventoryQty: true } } } },
  shopifyProduct: { select: { shopifyProductId: true } },
  scores: { select: { confidence: true }, orderBy: { createdAt: "desc" as const }, take: 1 },
} as const;

type RawSummary = {
  id: string;
  title: string;
  status: string;
  imageUrl: string | null;
  latestScore: number | null;
  scoreDelta: number | null;
  unitCost: number | null;
  shippingCost: number | null;
  recommendedPrice: number | null;
  estimatedProfit: number | null;
  estimatedMargin: number | null;
  outOfStock: boolean;
  alert: string | null;
  category: string | null;
  updatedAt: Date;
  cjProduct: { cjProductId: string; variants: Array<{ inventoryQty: number | null }> } | null;
  shopifyProduct: { shopifyProductId: string } | null;
  scores: Array<{ confidence: string }>;
};

function toSummary(row: RawSummary): ProductSummary {
  // Sum only the variants CJ actually reported on. If none were reported the
  // total stays null — "unknown", not "zero".
  const reported = (row.cjProduct?.variants ?? [])
    .map((v) => v.inventoryQty)
    .filter((q): q is number => typeof q === "number");

  return {
    id: row.id,
    title: row.title,
    status: row.status,
    imageUrl: row.imageUrl,
    latestScore: row.latestScore,
    scoreDelta: row.scoreDelta,
    confidence: row.scores[0]?.confidence ?? null,
    unitCost: row.unitCost,
    shippingCost: row.shippingCost,
    recommendedPrice: row.recommendedPrice,
    estimatedProfit: row.estimatedProfit,
    estimatedMargin: row.estimatedMargin,
    outOfStock: row.outOfStock,
    alert: row.alert,
    totalInventory: reported.length > 0 ? reported.reduce((a, b) => a + b, 0) : null,
    cjProductId: row.cjProduct?.cjProductId ?? null,
    shopifyProductId: row.shopifyProduct?.shopifyProductId ?? null,
    category: row.category,
    updatedAt: row.updatedAt,
  };
}

/** Statuses excluded from opportunity shelves. */
const NOT_OPPORTUNITIES: ProductStatus[] = ["REJECTED", "OUT_OF_STOCK"];

export interface ShelfDefinition {
  id: string;
  title: string;
  description: string;
  products: ProductSummary[];
}

/** Every shelf on the overview, built in one pass. */
export async function getDashboardShelves(limit = 8): Promise<ShelfDefinition[]> {
  const [topWinners, newOpportunities, trending, highMargin, lowCompetition, slipping, recent] = await Promise.all([
    prisma.product.findMany({
      where: { status: { notIn: NOT_OPPORTUNITIES }, latestScore: { gte: 65 } },
      orderBy: { latestScore: "desc" },
      take: limit,
      select: summarySelect,
    }),
    prisma.product.findMany({
      where: {
        status: { notIn: NOT_OPPORTUNITIES },
        latestScore: { gte: 55 },
        createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: summarySelect,
    }),
    prisma.product.findMany({
      where: { status: { notIn: NOT_OPPORTUNITIES }, scoreDelta: { gt: 3 } },
      orderBy: { scoreDelta: "desc" },
      take: limit,
      select: summarySelect,
    }),
    prisma.product.findMany({
      where: { status: { notIn: NOT_OPPORTUNITIES }, estimatedMargin: { gte: 30 } },
      orderBy: { estimatedMargin: "desc" },
      take: limit,
      select: summarySelect,
    }),
    // "Low competition" is defined by the stored competition subscore, so this
    // shelf and the detail page always agree on what low means.
    prisma.product.findMany({
      where: {
        status: { notIn: NOT_OPPORTUNITIES },
        scores: { some: { competition: { gte: 70 } } },
      },
      orderBy: { latestScore: "desc" },
      take: limit,
      select: summarySelect,
    }),
    prisma.product.findMany({
      where: { scoreDelta: { lt: -5 } },
      orderBy: { scoreDelta: "asc" },
      take: limit,
      select: summarySelect,
    }),
    prisma.product.findMany({
      where: { latestScoreAt: { not: null } },
      orderBy: { latestScoreAt: "desc" },
      take: limit,
      select: summarySelect,
    }),
  ]);

  const shelves: ShelfDefinition[] = [
    {
      id: "winners",
      title: "Top winning products",
      description: "Highest overall scores across demand, economics, fulfilment and competition.",
      products: topWinners.map(toSummary),
    },
    {
      id: "new",
      title: "New opportunities",
      description: "Discovered in the last seven days and scoring above the shortlist threshold.",
      products: newOpportunities.map(toSummary),
    },
    {
      id: "trending",
      title: "Gaining momentum",
      description: "Score has risen since the previous research run.",
      products: trending.map(toSummary),
    },
    {
      id: "margin",
      title: "High margin",
      description: "Estimated net margin of 30% or more after fees and the advertising allowance.",
      products: highMargin.map(toSummary),
    },
    {
      id: "uncontested",
      title: "Low competition",
      description: "Few established sellers relative to the rest of the catalog.",
      products: lowCompetition.map(toSummary),
    },
    {
      id: "slipping",
      title: "Losing momentum",
      description: "Score has fallen materially — worth reviewing before spending more on ads.",
      products: slipping.map(toSummary),
    },
    {
      id: "recent",
      title: "Recently analyzed",
      description: "The most recent products the research engine scored.",
      products: recent.map(toSummary),
    },
  ];

  return shelves.filter((shelf) => shelf.products.length > 0);
}

export interface CatalogFilters {
  search?: string;
  status?: string;
  minScore?: number;
  maxCost?: number;
  minMargin?: number;
  inStockOnly?: boolean;
  sort?: "score" | "margin" | "profit" | "recent" | "cost";
  page?: number;
  pageSize?: number;
}

export async function getCatalog(filters: CatalogFilters) {
  const pageSize = Math.min(filters.pageSize ?? 24, 100);
  const page = Math.max(1, filters.page ?? 1);

  const where = {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.minScore !== undefined ? { latestScore: { gte: filters.minScore } } : {}),
    ...(filters.maxCost !== undefined ? { unitCost: { lte: filters.maxCost } } : {}),
    ...(filters.minMargin !== undefined ? { estimatedMargin: { gte: filters.minMargin } } : {}),
    ...(filters.inStockOnly ? { outOfStock: false } : {}),
    ...(filters.search
      ? {
          OR: [
            { title: { contains: filters.search } },
            { category: { contains: filters.search } },
            { researchKeyword: { contains: filters.search } },
          ],
        }
      : {}),
  };

  const orderBy =
    filters.sort === "margin"
      ? { estimatedMargin: "desc" as const }
      : filters.sort === "profit"
        ? { estimatedProfit: "desc" as const }
        : filters.sort === "cost"
          ? { unitCost: "asc" as const }
          : filters.sort === "recent"
            ? { updatedAt: "desc" as const }
            : { latestScore: "desc" as const };

  const [rows, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: summarySelect,
    }),
    prisma.product.count({ where }),
  ]);

  return { products: rows.map(toSummary), total, page, pageSize };
}

/** Headline counters for the dashboard. */
export async function getOverviewStats() {
  const [total, promising, live, outOfStock, alerts, lastRun, avgScore] = await Promise.all([
    prisma.product.count(),
    prisma.product.count({ where: { status: { in: ["PROMISING", "SHORTLISTED", "READY_TO_IMPORT"] } } }),
    prisma.product.count({ where: { status: "LIVE" } }),
    prisma.product.count({ where: { outOfStock: true } }),
    prisma.product.count({ where: { alert: { not: null } } }),
    prisma.researchRun.findFirst({ orderBy: { startedAt: "desc" } }),
    prisma.product.aggregate({ _avg: { latestScore: true }, where: { latestScore: { not: null } } }),
  ]);

  return {
    total,
    promising,
    live,
    outOfStock,
    alerts,
    averageScore: avgScore._avg.latestScore,
    lastRun: lastRun
      ? {
          id: lastRun.id,
          status: lastRun.status,
          startedAt: lastRun.startedAt,
          finishedAt: lastRun.finishedAt,
          discovered: lastRun.productsDiscovered,
          scored: lastRun.productsScored,
          cjApiCalls: lastRun.cjApiCalls,
          cacheHits: lastRun.cacheHits,
        }
      : null,
  };
}

/** Full detail for the analysis page. */
export async function getProductDetail(id: string) {
  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      cjProduct: { include: { variants: { orderBy: { cost: "asc" } }, freight: { orderBy: { price: "asc" } } } },
      scores: { orderBy: { createdAt: "desc" }, take: 30 },
      signals: { orderBy: { observedAt: "desc" }, take: 40 },
      trendPoints: { orderBy: { periodStart: "asc" } },
      analyses: { orderBy: { createdAt: "desc" }, take: 4 },
      shopifyProduct: { include: { variants: { include: { mapping: true } } } },
      events: { orderBy: { createdAt: "desc" }, take: 25 },
    },
  });

  if (!product) return null;

  const latestScore = product.scores[0];
  const breakdown = latestScore
    ? parseJson<{
        components?: Record<string, { value: number | null; explanation: string; sources: string[]; effectiveWeight: number; inputs: Record<string, unknown> }>;
        gates?: Array<{ rule: string; cap: number; reason: string }>;
        rawTotal?: number;
      }>(latestScore.breakdownJson, {})
    : {};

  const research = product.analyses.find((a) => a.kind === "research");
  const listing = product.analyses.find((a) => a.kind === "listing");

  return {
    product,
    latestScore,
    breakdown,
    research: research ? parseJson<Record<string, unknown>>(research.contentJson, {}) : null,
    researchModel: research?.model ?? null,
    listing: listing ? parseJson<Record<string, unknown>>(listing.contentJson, {}) : null,
    images: parseJson<string[]>(product.cjProduct?.imagesJson ?? null, []),
  };
}

/**
 * How many demo products are present.
 *
 * Drives the demo banner. Counting rows rather than reading a flag means the
 * banner cannot disagree with what is on screen.
 */
export async function countDemoProducts(): Promise<number> {
  return prisma.product.count({ where: { discoveredVia: "demo-seed" } });
}
