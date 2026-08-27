import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env, integrationStatuses, publicConfig, resetEnvCache } from "./env";

/**
 * The governing rule: a missing or blank credential is an expected state that
 * must be reported, never a crash and never a silent default.
 */

const ORIGINAL = { ...process.env };

beforeEach(() => {
  resetEnvCache();
});

afterEach(() => {
  process.env = { ...ORIGINAL };
  resetEnvCache();
});

describe("env", () => {
  it("treats blank variables as unset rather than invalid", () => {
    // This is exactly what copying .env.example produces.
    process.env.CJ_EMAIL = "";
    process.env.CJ_API_KEY = "";
    process.env.SHOPIFY_ADMIN_TOKEN = "   ";
    process.env.ANTHROPIC_API_KEY = "";

    expect(() => env()).not.toThrow();
    expect(env().CJ_EMAIL).toBeUndefined();
    expect(env().SHOPIFY_ADMIN_TOKEN).toBeUndefined();
  });

  it("falls back to defaults when a defaulted variable is blank", () => {
    process.env.SHOPIFY_API_VERSION = "";
    process.env.TRENDS_PROVIDER = "";

    expect(env().SHOPIFY_API_VERSION).toBe("2025-07");
    expect(env().TRENDS_PROVIDER).toBe("none");
  });

  it("reports each integration as unconfigured with the variables that would fix it", () => {
    process.env.CJ_EMAIL = "";
    process.env.CJ_API_KEY = "";
    resetEnvCache();

    const cj = integrationStatuses().find((i) => i.id === "cj")!;
    expect(cj.configured).toBe(false);
    expect(cj.requires).toContain("CJ_API_KEY");
    expect(cj.impact.length).toBeGreaterThan(10);
  });

  it("marks an integration configured only when every credential is present", () => {
    process.env.CJ_EMAIL = "operator@example.com";
    process.env.CJ_API_KEY = "";
    resetEnvCache();
    expect(integrationStatuses().find((i) => i.id === "cj")!.configured).toBe(false);

    process.env.CJ_API_KEY = "key-value";
    resetEnvCache();
    expect(integrationStatuses().find((i) => i.id === "cj")!.configured).toBe(true);
  });

  it("requires the matching credential for the selected trends provider", () => {
    process.env.TRENDS_PROVIDER = "serpapi";
    process.env.SERPAPI_KEY = "";
    resetEnvCache();
    expect(integrationStatuses().find((i) => i.id === "trends")!.configured).toBe(false);

    process.env.SERPAPI_KEY = "abc123";
    resetEnvCache();
    expect(integrationStatuses().find((i) => i.id === "trends")!.configured).toBe(true);
  });

  it("never exposes a credential value in the client-facing config", () => {
    process.env.CJ_EMAIL = "operator@example.com";
    process.env.CJ_API_KEY = "super-secret-key";
    process.env.SHOPIFY_ADMIN_TOKEN = "shpat_secret";
    process.env.ANTHROPIC_API_KEY = "sk-ant-secret";
    resetEnvCache();

    const serialised = JSON.stringify(publicConfig());
    expect(serialised).not.toContain("super-secret-key");
    expect(serialised).not.toContain("shpat_secret");
    expect(serialised).not.toContain("sk-ant-secret");
    expect(serialised).not.toContain("operator@example.com");
  });
});
