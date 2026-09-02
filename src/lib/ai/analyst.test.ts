import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import {
  clampAnalysisScores,
  clampListingLengths,
  estimateCostUsd,
  factSheet,
  hashPrompt,
  mapAnthropicError,
  renderDescriptionHtml,
  researchPromptHash,
  type ListingContent,
  type ProductFacts,
  type ResearchAnalysis,
} from "./analyst";
import { AuthError, ProviderError, RateLimitError, isRetryable } from "../errors";
import { resetEnvCache } from "../env";

const ORIGINAL = { ...process.env };

beforeEach(() => resetEnvCache());
afterEach(() => {
  process.env = { ...ORIGINAL };
  resetEnvCache();
});

describe("factSheet", () => {
  it("names every unmeasured field instead of omitting it silently", () => {
    // The model must be able to tell "not measured" from "not mentioned",
    // otherwise it fills the gap with a plausible invention.
    const sheet = factSheet({ title: "Neck massager", unitCost: 8.4 });

    expect(sheet).toContain("NOT MEASURED");
    expect(sheet).toContain("Supplier stock (units)");
    expect(sheet).toContain("do not estimate these as if they were facts");
  });

  it("lists only the facts that are present", () => {
    const sheet = factSheet({ title: "Neck massager", unitCost: 8.4, totalInventory: 340 });

    expect(sheet).toContain("Supplier unit cost (USD): 8.4");
    expect(sheet).toContain("Supplier stock (units): 340");
    // A present field must not also appear in the unknown list.
    const unknownSection = sheet.split("NOT MEASURED")[1] ?? "";
    expect(unknownSection).not.toContain("Supplier stock (units)");
  });

  it("treats zero as a measured value, not a missing one", () => {
    // Zero stock is a fact with real consequences; it must reach the model.
    const sheet = factSheet({ title: "Widget", totalInventory: 0 });
    expect(sheet).toContain("Supplier stock (units): 0");
  });
});

describe("prompt hashing", () => {
  it("gives identical facts the same hash, so an answer can be reused", () => {
    const facts: ProductFacts = { title: "Neck massager", unitCost: 8.4, totalInventory: 340 };
    expect(researchPromptHash(facts)).toBe(researchPromptHash({ ...facts }));
  });

  it("changes when a fact changes, so a stale answer is not reused", () => {
    const base: ProductFacts = { title: "Neck massager", unitCost: 8.4 };
    expect(researchPromptHash(base)).not.toBe(researchPromptHash({ ...base, unitCost: 11.2 }));
  });

  it("separates the system prompt from the user prompt", () => {
    // "ab" + "c" must not collide with "a" + "bc".
    expect(hashPrompt("ab", "c")).not.toBe(hashPrompt("a", "bc"));
  });
});

describe("mapAnthropicError", () => {
  /** Build a typed SDK error without making a network call. */
  const sdkError = <T>(Ctor: new (...args: never[]) => T, status: number, message: string): T =>
    // The SDK's error constructors take (status, error, message, headers).
    new (Ctor as unknown as new (s: number, e: unknown, m: string, h: unknown) => T)(status, {}, message, undefined);

  it("maps a rejected key to a non-retryable auth error", () => {
    const mapped = mapAnthropicError(sdkError(Anthropic.AuthenticationError, 401, "invalid x-api-key"));

    expect(mapped).toBeInstanceOf(AuthError);
    // Retrying a bad key just burns time and rate limit.
    expect(isRetryable(mapped)).toBe(false);
  });

  it("maps a rate limit to a retryable error", () => {
    const mapped = mapAnthropicError(sdkError(Anthropic.RateLimitError, 429, "rate limit"));

    expect(mapped).toBeInstanceOf(RateLimitError);
    expect(isRetryable(mapped)).toBe(true);
  });

  it("maps a bad request to a non-retryable provider error", () => {
    // A malformed request fails identically on every attempt.
    const mapped = mapAnthropicError(sdkError(Anthropic.BadRequestError, 400, "max_tokens too large"));

    expect(mapped).toBeInstanceOf(ProviderError);
    expect(isRetryable(mapped)).toBe(false);
  });

  it("names the configured model when it is not found", () => {
    process.env.ANTHROPIC_MODEL = "claude-does-not-exist";
    resetEnvCache();

    const mapped = mapAnthropicError(sdkError(Anthropic.NotFoundError, 404, "not found"));
    expect(mapped.message).toContain("claude-does-not-exist");
    expect(mapped.message).toContain("ANTHROPIC_MODEL");
  });

  it("passes a plain Error through unchanged", () => {
    const original = new Error("something else");
    expect(mapAnthropicError(original)).toBe(original);
  });
});

describe("estimateCostUsd", () => {
  it("prices a known model", () => {
    // 1M input + 1M output on Opus 5 at $5 / $25.
    expect(estimateCostUsd("claude-opus-5", 1_000_000, 1_000_000)).toBeCloseTo(30, 5);
  });

  it("returns undefined for an unknown model rather than guessing zero", () => {
    // Reporting $0.00 for an unpriced model would understate real spend.
    expect(estimateCostUsd("some-future-model", 1_000_000, 1_000_000)).toBeUndefined();
  });

  it("falls back to the base model when given a dated snapshot id", () => {
    expect(estimateCostUsd("claude-opus-5-20260101", 1_000_000, 0)).toBeCloseTo(5, 5);
  });

  it("honours an explicit rate override", () => {
    process.env.ANTHROPIC_RATE_OVERRIDE = "2:8";
    expect(estimateCostUsd("anything-at-all", 1_000_000, 1_000_000)).toBeCloseTo(10, 5);
  });

  it("ignores a malformed override rather than producing a NaN cost", () => {
    process.env.ANTHROPIC_RATE_OVERRIDE = "not-a-rate";
    expect(estimateCostUsd("claude-opus-5", 1_000_000, 0)).toBeCloseTo(5, 5);
  });
});

describe("clampAnalysisScores", () => {
  const base: ResearchAnalysis = {
    summary: "s",
    targetCustomer: "t",
    whyItCouldSell: "w",
    whyNow: "n",
    marketingAngles: [],
    adConcepts: [],
    objections: [],
    risks: [],
    positioning: "p",
    scores: {
      impulseBuy: 120,
      problemSolving: -30,
      differentiation: 55,
      seasonality: 40,
      marketSize: 60,
      repeatPurchase: 20,
      acquisitionDifficulty: 70,
    },
    scoreRationale: "r",
  };

  it("clamps out-of-range judgements into 0-100", () => {
    // Structured outputs guarantee a number, not a bounded one.
    const clamped = clampAnalysisScores(base);
    expect(clamped.scores.impulseBuy).toBe(100);
    expect(clamped.scores.problemSolving).toBe(0);
  });

  it("leaves in-range judgements untouched", () => {
    const clamped = clampAnalysisScores(base);
    expect(clamped.scores.differentiation).toBe(55);
    expect(clamped.scores.acquisitionDifficulty).toBe(70);
  });

  it("replaces a non-finite value with a neutral midpoint", () => {
    const clamped = clampAnalysisScores({
      ...base,
      scores: { ...base.scores, marketSize: Number.NaN },
    });
    expect(clamped.scores.marketSize).toBe(50);
  });
});

describe("clampListingLengths", () => {
  const base: ListingContent = {
    title: "x".repeat(400),
    hook: "h",
    benefits: [],
    features: [],
    specifications: [],
    faq: [],
    seoTitle: "y".repeat(200),
    seoDescription: "z".repeat(500),
    tags: Array.from({ length: 400 }, (_, i) => `t${i}`),
    productType: "Type",
    collectionSuggestion: "Collection",
    imagePrompts: [],
  };

  it("trims fields to the limits Shopify enforces", () => {
    // Exceeding these makes productSet reject the whole mutation.
    const clamped = clampListingLengths(base);
    expect(clamped.title.length).toBe(255);
    expect(clamped.seoTitle.length).toBe(70);
    expect(clamped.seoDescription.length).toBe(320);
    expect(clamped.tags.length).toBe(250);
  });
});

describe("renderDescriptionHtml", () => {
  const content: ListingContent = {
    title: "Neck massager",
    hook: "A compact massager.",
    benefits: [{ heading: "Portable", body: "Fits in a bag." }],
    features: ["Rechargeable"],
    specifications: [],
    faq: [{ question: "Is it cordless?", answer: "Yes." }],
    seoTitle: "Neck massager",
    seoDescription: "A compact massager.",
    tags: ["wellness"],
    productType: "Wellness",
    collectionSuggestion: "Wellness",
    imagePrompts: [],
  };

  it("escapes model-supplied text so it cannot inject markup", () => {
    // The copy passes through a model and, before that, supplier text.
    const html = renderDescriptionHtml({
      ...content,
      hook: '<script>alert("x")</script>',
    });

    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("omits sections that have no content rather than emitting empty headings", () => {
    const html = renderDescriptionHtml(content);
    expect(html).not.toContain("Specifications");
    expect(html).toContain("Features");
    expect(html).toContain("Frequently asked questions");
  });

  it("includes the shipping note only when one is supplied", () => {
    expect(renderDescriptionHtml(content)).not.toContain("Shipping");
    expect(renderDescriptionHtml(content, "Ships worldwide.")).toContain("Ships worldwide.");
  });
});
