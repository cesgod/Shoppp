import { z } from "zod";
import { env } from "../env";
import { cachedJson, configureRateLimit } from "../http";
import { createLogger, describeError } from "../logger";
import {
  growthFromSeries,
  type SignalProvider,
  type SignalQuery,
  type SignalResult,
  type TrendSeriesPoint,
} from "./types";

const log = createLogger("signals");

const TREND_CACHE_TTL = 12 * 60 * 60 * 1000; // Trend data moves slowly.

configureRateLimit("serpapi", { requests: 1, intervalMs: 1_000 });
configureRateLimit("dataforseo", { requests: 1, intervalMs: 1_200 });

// ---------------------------------------------------------------------------
// SerpApi — Google Trends
// ---------------------------------------------------------------------------

const serpApiTrends = z.object({
  interest_over_time: z
    .object({
      timeline_data: z
        .array(
          z.object({
            timestamp: z.string().nullish(),
            date: z.string().nullish(),
            values: z
              .array(z.object({ extracted_value: z.number().nullish(), value: z.string().nullish() }))
              .nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
  error: z.string().nullish(),
});

export const serpApiProvider: SignalProvider = {
  id: "serpapi-google-trends",
  label: "Google Trends via SerpApi",
  supplies: ["search_trend", "trend_growth"],
  requires: ["TRENDS_PROVIDER=serpapi", "SERPAPI_KEY"],

  isConfigured() {
    const e = env();
    return e.TRENDS_PROVIDER === "serpapi" && Boolean(e.SERPAPI_KEY);
  },

  async fetch(query: SignalQuery, onRequest?: () => void): Promise<SignalResult> {
    if (!this.isConfigured()) {
      return {
        available: false,
        provider: this.id,
        reason: "SerpApi is not configured, so no search-trend data can be retrieved.",
        fixable: true,
      };
    }

    const e = env();
    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_trends");
    url.searchParams.set("q", query.keyword);
    url.searchParams.set("data_type", "TIMESERIES");
    url.searchParams.set("date", "today 12-m");
    if (query.countryCode) url.searchParams.set("geo", query.countryCode);
    url.searchParams.set("api_key", e.SERPAPI_KEY!);

    try {
      const raw = await cachedJson<unknown>({
        provider: "serpapi",
        endpoint: "google_trends",
        url: url.toString(),
        cacheTtlMs: TREND_CACHE_TTL,
        // The API key must not enter the cache key.
        cacheParams: { keyword: query.keyword, geo: query.countryCode },
        onRequest,
      });

      const parsed = serpApiTrends.safeParse(raw);
      if (!parsed.success) {
        return { available: false, provider: this.id, reason: "SerpApi returned an unrecognised response.", fixable: false };
      }
      if (parsed.data.error) {
        return { available: false, provider: this.id, reason: `SerpApi: ${parsed.data.error}`, fixable: false };
      }

      const timeline = parsed.data.interest_over_time?.timeline_data ?? [];
      const series: TrendSeriesPoint[] = timeline
        .map((point) => {
          const value = point.values?.[0]?.extracted_value;
          const stamp = point.timestamp ? new Date(Number(point.timestamp) * 1000) : undefined;
          if (value === null || value === undefined || !stamp || Number.isNaN(stamp.getTime())) return null;
          return { periodStart: stamp, value };
        })
        .filter((p): p is TrendSeriesPoint => p !== null);

      if (series.length === 0) {
        return {
          available: false,
          provider: this.id,
          reason: `Google Trends has no interest data for "${query.keyword}" — the term is likely too specific.`,
          fixable: false,
        };
      }

      // Recent interest: the mean of the last four periods, already 0-100.
      const recent = series.slice(-4);
      const level = recent.reduce((sum, p) => sum + p.value, 0) / recent.length;
      const growthPercent = growthFromSeries(series);

      return {
        available: true,
        provider: this.id,
        series,
        growthPercent,
        observations: [
          {
            kind: "search_trend",
            value: Math.max(0, Math.min(100, level)),
            confidence: series.length >= 20 ? 0.85 : 0.6,
            rawValue: String(Math.round(level)),
            unit: "google-trends-index",
          },
          ...(growthPercent !== undefined
            ? [
                {
                  kind: "trend_growth" as const,
                  value: Math.max(0, Math.min(100, 50 + growthPercent / 4)),
                  confidence: 0.7,
                  rawValue: `${growthPercent.toFixed(1)}%`,
                  unit: "percent-change",
                },
              ]
            : []),
        ],
      };
    } catch (err) {
      log.warn("SerpApi request failed", { keyword: query.keyword, ...describeError(err) });
      return {
        available: false,
        provider: this.id,
        reason: `SerpApi request failed: ${describeError(err).message}`,
        fixable: false,
      };
    }
  },
};

// ---------------------------------------------------------------------------
// DataForSEO — Google Trends
// ---------------------------------------------------------------------------

const dfsTrends = z.object({
  status_code: z.number().nullish(),
  status_message: z.string().nullish(),
  tasks: z
    .array(
      z.object({
        status_code: z.number().nullish(),
        status_message: z.string().nullish(),
        result: z
          .array(
            z.object({
              items: z
                .array(
                  z.object({
                    type: z.string().nullish(),
                    data: z
                      .array(
                        z.object({
                          date_from: z.string().nullish(),
                          timestamp: z.number().nullish(),
                          values: z.array(z.number().nullable()).nullish(),
                        }),
                      )
                      .nullish(),
                  }),
                )
                .nullish(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
});

export const dataForSeoProvider: SignalProvider = {
  id: "dataforseo-google-trends",
  label: "Google Trends via DataForSEO",
  supplies: ["search_trend", "trend_growth"],
  requires: ["TRENDS_PROVIDER=dataforseo", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"],

  isConfigured() {
    const e = env();
    return e.TRENDS_PROVIDER === "dataforseo" && Boolean(e.DATAFORSEO_LOGIN && e.DATAFORSEO_PASSWORD);
  },

  async fetch(query: SignalQuery, onRequest?: () => void): Promise<SignalResult> {
    if (!this.isConfigured()) {
      return {
        available: false,
        provider: this.id,
        reason: "DataForSEO is not configured, so no search-trend data can be retrieved.",
        fixable: true,
      };
    }

    const e = env();
    const auth = Buffer.from(`${e.DATAFORSEO_LOGIN}:${e.DATAFORSEO_PASSWORD}`).toString("base64");

    try {
      const raw = await cachedJson<unknown>({
        provider: "dataforseo",
        endpoint: "google_trends_explore",
        url: "https://api.dataforseo.com/v3/keywords_data/google_trends/explore/live",
        method: "POST",
        headers: { Authorization: `Basic ${auth}` },
        body: [
          {
            keywords: [query.keyword],
            location_code: query.countryCode === "US" ? 2840 : undefined,
            time_range: "past_12_months",
            item_types: ["google_trends_graph"],
          },
        ],
        // POST requests are not cached by `cachedJson`; the explicit key below
        // is kept so a future switch to GET keeps the same cache identity.
        cacheTtlMs: 0,
        cacheParams: { keyword: query.keyword, geo: query.countryCode },
        onRequest,
      });

      const parsed = dfsTrends.safeParse(raw);
      if (!parsed.success) {
        return { available: false, provider: this.id, reason: "DataForSEO returned an unrecognised response.", fixable: false };
      }

      const task = parsed.data.tasks?.[0];
      if (task?.status_code && task.status_code >= 40000) {
        return {
          available: false,
          provider: this.id,
          reason: `DataForSEO: ${task.status_message ?? "request rejected"}`,
          fixable: false,
        };
      }

      const graph = task?.result?.[0]?.items?.find((i) => i.type === "google_trends_graph");
      const series: TrendSeriesPoint[] = (graph?.data ?? [])
        .map((point) => {
          const value = point.values?.find((v): v is number => typeof v === "number");
          const stamp = point.timestamp
            ? new Date(point.timestamp * 1000)
            : point.date_from
              ? new Date(point.date_from)
              : undefined;
          if (value === undefined || !stamp || Number.isNaN(stamp.getTime())) return null;
          return { periodStart: stamp, value };
        })
        .filter((p): p is TrendSeriesPoint => p !== null);

      if (series.length === 0) {
        return {
          available: false,
          provider: this.id,
          reason: `DataForSEO returned no interest data for "${query.keyword}".`,
          fixable: false,
        };
      }

      const recent = series.slice(-4);
      const level = recent.reduce((sum, p) => sum + p.value, 0) / recent.length;
      const growthPercent = growthFromSeries(series);

      return {
        available: true,
        provider: this.id,
        series,
        growthPercent,
        observations: [
          {
            kind: "search_trend",
            value: Math.max(0, Math.min(100, level)),
            confidence: 0.8,
            rawValue: String(Math.round(level)),
            unit: "google-trends-index",
          },
          ...(growthPercent !== undefined
            ? [
                {
                  kind: "trend_growth" as const,
                  value: Math.max(0, Math.min(100, 50 + growthPercent / 4)),
                  confidence: 0.7,
                  rawValue: `${growthPercent.toFixed(1)}%`,
                  unit: "percent-change",
                },
              ]
            : []),
        ],
      };
    } catch (err) {
      log.warn("DataForSEO request failed", { keyword: query.keyword, ...describeError(err) });
      return {
        available: false,
        provider: this.id,
        reason: `DataForSEO request failed: ${describeError(err).message}`,
        fixable: false,
      };
    }
  },
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const PROVIDERS: SignalProvider[] = [serpApiProvider, dataForSeoProvider];

export function allProviders(): SignalProvider[] {
  return PROVIDERS;
}

export function activeProviders(): SignalProvider[] {
  return PROVIDERS.filter((p) => p.isConfigured());
}

/**
 * Query every configured provider and merge their observations.
 *
 * When nothing is configured this returns an empty observation set together
 * with the reasons — the caller records those reasons against the product so
 * the UI can explain precisely why a component is blank.
 */
export async function gatherSignals(
  query: SignalQuery,
  onRequest?: () => void,
): Promise<{ results: SignalResult[]; unavailableReasons: string[] }> {
  const providers = activeProviders();

  if (providers.length === 0) {
    return {
      results: [],
      unavailableReasons: [
        "No search-trend provider is configured. Set TRENDS_PROVIDER and its credentials to score the demand and trend components.",
      ],
    };
  }

  const results = await Promise.all(providers.map((p) => p.fetch(query, onRequest)));
  return {
    results,
    unavailableReasons: results.filter((r): r is Extract<SignalResult, { available: false }> => !r.available).map((r) => r.reason),
  };
}
