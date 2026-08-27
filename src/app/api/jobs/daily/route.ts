import { z } from "zod";
import { assertJobAuth, handle, readJson } from "@/lib/api";
import { runDiscovery } from "@/lib/pipeline/discovery";
import { detectMomentumLoss, runSync } from "@/lib/pipeline/sync";
import { purgeExpiredCache } from "@/lib/http";
import { prisma } from "@/lib/db";
import { cj } from "@/lib/cj/client";
import { shopifyConfigured } from "@/lib/shopify/client";

export const maxDuration = 800;

/**
 * Scheduled daily job.
 *
 * Order matters: sync first so stock and pricing on live products are correct
 * before anything new is imported, then discovery, then housekeeping.
 *
 * Search terms come from the request or, failing that, from the keywords of
 * previously successful runs — so a cron trigger needs no configuration and
 * the operator's own research focus drives it.
 *
 * Protected by JOB_SECRET; see assertJobAuth.
 */

const schema = z.object({
  keywords: z.array(z.string().min(2).max(120)).max(20).optional(),
  limitPerKeyword: z.number().int().min(1).max(40).optional(),
  syncPrices: z.boolean().optional(),
  skipDiscovery: z.boolean().optional(),
});

export async function POST(request: Request) {
  return handle("job:daily", async () => {
    assertJobAuth(request);

    const parsed = schema.safeParse(await readJson(request));
    const options = parsed.success ? parsed.data : {};

    const summary: Record<string, unknown> = { startedAt: new Date().toISOString() };

    // --- 1. Keep live products honest ---------------------------------------
    if (cj.isConfigured() && shopifyConfigured()) {
      summary.sync = await runSync({ syncPrices: options.syncPrices ?? false });
      summary.losingMomentum = await detectMomentumLoss();
    } else {
      summary.sync = { skipped: "CJ and Shopify must both be configured to sync." };
    }

    // --- 2. Look for new opportunities --------------------------------------
    if (!options.skipDiscovery && cj.isConfigured()) {
      const keywords = options.keywords ?? (await recentKeywords());
      if (keywords.length > 0) {
        summary.discovery = await runDiscovery({
          keywords,
          limitPerKeyword: options.limitPerKeyword ?? 12,
          trigger: "scheduled",
        });
      } else {
        summary.discovery = { skipped: "No search terms supplied and no previous runs to draw from." };
      }
    } else {
      summary.discovery = { skipped: options.skipDiscovery ? "Disabled for this run." : "CJ is not configured." };
    }

    // --- 3. Housekeeping ------------------------------------------------------
    summary.cacheEntriesPurged = await purgeExpiredCache();
    summary.finishedAt = new Date().toISOString();

    return summary;
  });
}

/** Reuse the search terms from recent successful runs. */
async function recentKeywords(): Promise<string[]> {
  const runs = await prisma.researchRun.findMany({
    where: { status: { in: ["COMPLETED", "PARTIAL"] }, paramsJson: { not: null } },
    orderBy: { startedAt: "desc" },
    take: 5,
    select: { paramsJson: true },
  });

  const seen = new Set<string>();
  for (const run of runs) {
    try {
      const parsed = JSON.parse(run.paramsJson!) as { keywords?: unknown };
      if (Array.isArray(parsed.keywords)) {
        for (const keyword of parsed.keywords) {
          if (typeof keyword === "string") seen.add(keyword);
        }
      }
    } catch {
      // A malformed params blob should not stop the job.
    }
  }

  return [...seen].slice(0, 10);
}
