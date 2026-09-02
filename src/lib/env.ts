import { z } from "zod";

/**
 * Environment configuration.
 *
 * Every credential lives here and nowhere else. Nothing in this file is ever
 * logged or serialised to the client — `publicConfig()` is the only value that
 * crosses to the browser, and it carries availability flags rather than values.
 *
 * Missing credentials are not a startup error. The system is designed to run
 * with a partial set of integrations and to report each one as unavailable,
 * because reporting "no data" is always preferable to inventing a number.
 */

/**
 * Treat an empty or whitespace-only variable as absent.
 *
 * `.env` files are routinely copied from `.env.example`, which leaves keys
 * present but blank. Without this, a blank `CJ_EMAIL=""` would fail validation
 * and crash the app, when the intended meaning is plainly "not configured yet".
 */
const blankAsUndefined = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), inner);

/** Same, but for a field that should fall back to a default when blank. */
const withDefault = <T extends z.ZodTypeAny>(inner: T, fallback: string) =>
  z.preprocess((v) => (typeof v !== "string" || v.trim() === "" ? fallback : v), inner);

const schema = z.object({
  DATABASE_PROVIDER: withDefault(z.enum(["sqlite", "postgresql"]), "sqlite"),
  DATABASE_URL: withDefault(z.string(), "file:./prisma/dev.db"),

  // --- CJdropshipping -------------------------------------------------------
  // Created at https://developers.cjdropshipping.com → API key.
  CJ_EMAIL: blankAsUndefined(z.string().email().optional()),
  CJ_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  CJ_API_BASE: withDefault(z.string().url(), "https://developers.cjdropshipping.com/api2.0/v1"),

  // --- Shopify Admin API ----------------------------------------------------
  // Custom app in the Shopify admin → Admin API access token (shpat_...).
  SHOPIFY_SHOP_DOMAIN: blankAsUndefined(z.string().min(1).optional()),
  SHOPIFY_ADMIN_TOKEN: blankAsUndefined(z.string().min(1).optional()),
  SHOPIFY_API_VERSION: withDefault(z.string(), "2025-07"),

  // --- AI analysis ----------------------------------------------------------
  ANTHROPIC_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  ANTHROPIC_MODEL: withDefault(z.string(), "claude-opus-5"),
  /// Thinking depth and token spend. Omit to use the model's default (high).
  ANTHROPIC_EFFORT: blankAsUndefined(z.enum(["low", "medium", "high", "xhigh", "max"]).optional()),
  /// "input:output" USD per million tokens, overriding the built-in estimate.
  ANTHROPIC_RATE_OVERRIDE: blankAsUndefined(z.string().regex(/^\d+(\.\d+)?:\d+(\.\d+)?$/).optional()),

  // --- Optional market-signal providers -------------------------------------
  // No official free Google Trends API exists; these hook up a third-party
  // provider if the operator has one. Absent = the signal reports unavailable.
  TRENDS_PROVIDER: withDefault(z.enum(["none", "serpapi", "dataforseo"]), "none"),
  SERPAPI_KEY: blankAsUndefined(z.string().min(1).optional()),
  DATAFORSEO_LOGIN: blankAsUndefined(z.string().min(1).optional()),
  DATAFORSEO_PASSWORD: blankAsUndefined(z.string().min(1).optional()),

  // --- Operational ----------------------------------------------------------
  /// Shared secret required by /api/jobs/* so a cron endpoint is not public.
  JOB_SECRET: blankAsUndefined(z.string().min(1).optional()),
  LOG_LEVEL: withDefault(z.enum(["debug", "info", "warn", "error"]), "info"),
  NODE_ENV: withDefault(z.enum(["development", "test", "production"]), "development"),
  /// Enables recorded-fixture responses for offline development. Explicitly
  /// opt-in, never the default, and surfaced in the UI when active.
  USE_FIXTURES: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Only structural problems (e.g. a malformed URL) reach here, since every
    // credential is optional. Surface the field names, never the values.
    const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration for: ${fields}`);
  }
  cached = parsed.data;
  return cached;
}

/** Reset memoised config. Test-only. */
export function resetEnvCache(): void {
  cached = null;
}

export type IntegrationId = "cj" | "shopify" | "ai" | "trends";

export interface IntegrationStatus {
  id: IntegrationId;
  label: string;
  configured: boolean;
  /** What the operator must set to enable it. */
  requires: string[];
  /** What stops working while it is unconfigured. */
  impact: string;
}

/**
 * Which integrations have credentials. This drives both the setup screen and
 * the scorer, which drops any component whose provider is unavailable.
 */
export function integrationStatuses(): IntegrationStatus[] {
  const e = env();
  return [
    {
      id: "cj",
      label: "CJdropshipping",
      configured: Boolean(e.CJ_EMAIL && e.CJ_API_KEY),
      requires: ["CJ_EMAIL", "CJ_API_KEY"],
      impact: "Product discovery, supplier cost, inventory and fulfilment mapping are unavailable.",
    },
    {
      id: "shopify",
      label: "Shopify Admin API",
      configured: Boolean(e.SHOPIFY_SHOP_DOMAIN && e.SHOPIFY_ADMIN_TOKEN),
      requires: ["SHOPIFY_SHOP_DOMAIN", "SHOPIFY_ADMIN_TOKEN"],
      impact: "Products cannot be created in or synced to the store.",
    },
    {
      id: "ai",
      label: "AI analysis (Anthropic)",
      configured: Boolean(e.ANTHROPIC_API_KEY),
      requires: ["ANTHROPIC_API_KEY"],
      impact: "Written analysis and generated listing copy are unavailable; numeric scoring still works.",
    },
    {
      id: "trends",
      label: "Search-trend provider",
      configured:
        (e.TRENDS_PROVIDER === "serpapi" && Boolean(e.SERPAPI_KEY)) ||
        (e.TRENDS_PROVIDER === "dataforseo" && Boolean(e.DATAFORSEO_LOGIN && e.DATAFORSEO_PASSWORD)),
      requires: ["TRENDS_PROVIDER", "SERPAPI_KEY or DATAFORSEO_LOGIN/PASSWORD"],
      impact: "Trend and search-demand components are excluded from the score and shown as unavailable.",
    },
  ];
}

export function isConfigured(id: IntegrationId): boolean {
  return integrationStatuses().find((s) => s.id === id)?.configured ?? false;
}

/** Safe subset for the browser: flags only, never secrets. */
export function publicConfig() {
  const e = env();
  return {
    integrations: integrationStatuses().map(({ id, label, configured, requires, impact }) => ({
      id,
      label,
      configured,
      requires,
      impact,
    })),
    usingFixtures: e.USE_FIXTURES === true,
    shopDomain: e.SHOPIFY_SHOP_DOMAIN ?? null,
  };
}
