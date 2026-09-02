import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";
import { createHash } from "node:crypto";
import { env, isConfigured } from "../env";
import { createLogger, describeError } from "../logger";
import { AuthError, IntegrationNotConfiguredError, ProviderError, RateLimitError } from "../errors";
import { withRetry } from "../http";

const log = createLogger("ai");

/**
 * AI product analysis and listing generation.
 *
 * Two guardrails shape everything in this module:
 *
 *  * The model is asked to *assess* a product from supplied facts, never to
 *    supply facts of its own. It does not invent stock levels, prices,
 *    certifications, testimonials or review counts — the prompts say so
 *    explicitly, and the output schema has no field for such a claim.
 *
 *  * Its qualitative 0-100 judgements (impulse-buy, differentiation, and so on)
 *    are clearly labelled as model estimates wherever they surface, and they
 *    feed only the `appeal` and `risk` components. Measured data — cost, stock,
 *    freight, trend — always comes from an API, never from the model.
 *
 * Responses are constrained with structured outputs rather than parsed out of
 * prose. The model cannot return a shape the schema forbids, which removes an
 * entire class of failure: a malformed reply used to cost a full retry, and a
 * subtly malformed one could slip a missing field through as `undefined`.
 *
 * The schemas below use `zod/v4` because that is the API the SDK's
 * `zodOutputFormat` helper accepts; the rest of the codebase stays on the zod
 * v3 API, which the same installed package provides.
 */

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!isConfigured("ai")) {
    throw new IntegrationNotConfiguredError("AI analysis", ["ANTHROPIC_API_KEY"]);
  }
  if (!client) {
    // Retries are handled by withRetry, which understands this system's error
    // taxonomy and shares backoff accounting with the other providers.
    client = new Anthropic({ apiKey: env().ANTHROPIC_API_KEY!, maxRetries: 0 });
  }
  return client;
}

export function aiConfigured(): boolean {
  return isConfigured("ai");
}

/** Reset the memoised client. Test-only. */
export function resetAiClient(): void {
  client = null;
}

/**
 * Translate the SDK's typed errors into the shared taxonomy.
 *
 * This is what makes retry behave: `withRetry` only retries what `isRetryable`
 * accepts, so without the mapping a 429 would be abandoned while a 400 would be
 * retried three times over. The SDK exposes typed classes for exactly this —
 * string-matching the message would break on any wording change.
 */
export function mapAnthropicError(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError) {
    return new AuthError("Anthropic", "the API key was rejected — check ANTHROPIC_API_KEY");
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new AuthError("Anthropic", "this API key is not permitted to use the requested model");
  }
  if (err instanceof Anthropic.RateLimitError) {
    const header = err.headers?.get?.("retry-after");
    const parsed = header ? Number(header) * 1000 : NaN;
    return new RateLimitError("Anthropic", Number.isFinite(parsed) ? parsed : 20_000);
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new ProviderError("Anthropic", `model "${env().ANTHROPIC_MODEL}" was not found — check ANTHROPIC_MODEL`, {
      httpStatus: 404,
    });
  }
  if (err instanceof Anthropic.BadRequestError) {
    // An over-long prompt or an unsupported parameter. Never retryable.
    return new ProviderError("Anthropic", `request rejected: ${err.message}`, { httpStatus: 400 });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProviderError("Anthropic", "could not reach the API", { httpStatus: 503 });
  }
  if (err instanceof Anthropic.APIError) {
    return new ProviderError("Anthropic", err.message, { httpStatus: err.status });
  }
  return err instanceof Error ? err : new Error(String(err));
}

// ---------------------------------------------------------------------------
// Cost accounting
// ---------------------------------------------------------------------------

/**
 * Per-million-token rates in USD, for estimating spend.
 *
 * Published prices change, so this is a labelled estimate rather than a billing
 * source of truth, and it is overridable without a code change. An unknown
 * model yields `undefined`, so the UI shows token counts alone rather than a
 * fabricated dollar figure — the same rule the rest of the system follows.
 */
const MODEL_RATES: Record<string, { input: number; output: number }> = {
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export function estimateCostUsd(model: string, inputTokens = 0, outputTokens = 0): number | undefined {
  // "input:output" in USD per million tokens, e.g. "5:25".
  const override = process.env.ANTHROPIC_RATE_OVERRIDE;
  if (override) {
    const [i, o] = override.split(":").map(Number);
    if (Number.isFinite(i) && Number.isFinite(o)) {
      return (inputTokens / 1e6) * i + (outputTokens / 1e6) * o;
    }
  }

  // Tolerate a dated snapshot id by falling back to its base model.
  const rate = MODEL_RATES[model] ?? MODEL_RATES[model.replace(/-\d{8}$/, "")];
  if (!rate) return undefined;
  return (inputTokens / 1e6) * rate.input + (outputTokens / 1e6) * rate.output;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const researchAnalysisSchema = z.object({
  summary: z.string(),
  targetCustomer: z.string(),
  whyItCouldSell: z.string(),
  whyNow: z.string(),
  marketingAngles: z.array(z.string()),
  adConcepts: z.array(z.string()),
  objections: z.array(z.string()),
  risks: z.array(z.string()),
  positioning: z.string(),
  /** The model's qualitative 0-100 judgements, feeding appeal and risk. */
  scores: z.object({
    impulseBuy: z.number(),
    problemSolving: z.number(),
    differentiation: z.number(),
    seasonality: z.number(),
    marketSize: z.number(),
    repeatPurchase: z.number(),
    acquisitionDifficulty: z.number(),
  }),
  scoreRationale: z.string(),
});

export type ResearchAnalysis = z.infer<typeof researchAnalysisSchema>;

export const listingContentSchema = z.object({
  title: z.string(),
  /** Short marketing paragraph opening the description. */
  hook: z.string(),
  benefits: z.array(z.object({ heading: z.string(), body: z.string() })),
  features: z.array(z.string()),
  specifications: z.array(z.object({ label: z.string(), value: z.string() })),
  faq: z.array(z.object({ question: z.string(), answer: z.string() })),
  seoTitle: z.string(),
  seoDescription: z.string(),
  tags: z.array(z.string()),
  productType: z.string(),
  collectionSuggestion: z.string(),
  imagePrompts: z.array(z.object({ role: z.string(), prompt: z.string() })),
});

export type ListingContent = z.infer<typeof listingContentSchema>;

/**
 * Clamp the model's 0-100 judgements into range.
 *
 * Structured outputs guarantee a number, not a bounded one, and the scorer
 * assumes 0-100. Clamping here stops a stray 120 from silently skewing the
 * appeal component.
 */
export function clampAnalysisScores(analysis: ResearchAnalysis): ResearchAnalysis {
  const clamp = (n: number) => Math.max(0, Math.min(100, Number.isFinite(n) ? n : 50));
  return {
    ...analysis,
    scores: {
      impulseBuy: clamp(analysis.scores.impulseBuy),
      problemSolving: clamp(analysis.scores.problemSolving),
      differentiation: clamp(analysis.scores.differentiation),
      seasonality: clamp(analysis.scores.seasonality),
      marketSize: clamp(analysis.scores.marketSize),
      repeatPurchase: clamp(analysis.scores.repeatPurchase),
      acquisitionDifficulty: clamp(analysis.scores.acquisitionDifficulty),
    },
  };
}

/** Trim generated copy to the limits Shopify enforces on its own fields. */
export function clampListingLengths(content: ListingContent): ListingContent {
  return {
    ...content,
    title: content.title.slice(0, 255),
    seoTitle: content.seoTitle.slice(0, 70),
    seoDescription: content.seoDescription.slice(0, 320),
    tags: content.tags.slice(0, 250),
  };
}

// ---------------------------------------------------------------------------
// Fact sheet
// ---------------------------------------------------------------------------

export interface ProductFacts {
  title: string;
  category?: string;
  description?: string;
  unitCost?: number;
  recommendedPrice?: number;
  netMarginPercent?: number;
  shippingCost?: number;
  shippingDaysMin?: number;
  shippingDaysMax?: number;
  totalInventory?: number;
  competingListings?: number;
  weightGrams?: number;
  material?: string;
  variantSummary?: string;
  reviewCount?: number;
  reviewAverage?: number;
  searchInterest?: number;
  trendGrowthPercent?: number;
}

/** Render only the facts we actually have, naming the rest as unknown. */
export function factSheet(facts: ProductFacts): string {
  const lines: Array<[string, unknown]> = [
    ["Product title (supplier's wording)", facts.title],
    ["Category", facts.category],
    ["Supplier description", facts.description?.slice(0, 1500)],
    ["Supplier unit cost (USD)", facts.unitCost],
    ["Recommended retail price (USD)", facts.recommendedPrice],
    ["Estimated net margin after fees and ads (%)", facts.netMarginPercent],
    ["Shipping cost (USD)", facts.shippingCost],
    [
      "Delivery window (days)",
      facts.shippingDaysMin && facts.shippingDaysMax ? `${facts.shippingDaysMin}-${facts.shippingDaysMax}` : undefined,
    ],
    ["Supplier stock (units)", facts.totalInventory],
    ["Sellers already listing this product", facts.competingListings],
    ["Weight (grams)", facts.weightGrams],
    ["Material", facts.material],
    ["Variants", facts.variantSummary],
    ["Supplier review count", facts.reviewCount],
    ["Supplier average rating (of 5)", facts.reviewAverage],
    ["Search interest index (0-100)", facts.searchInterest],
    ["Search trend change (%)", facts.trendGrowthPercent],
  ];

  const known = lines
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `- ${k}: ${v}`);

  const unknown = lines.filter(([, v]) => v === undefined || v === null || v === "").map(([k]) => k);

  return [
    "KNOWN FACTS:",
    ...known,
    "",
    unknown.length
      ? `NOT MEASURED (treat as unknown — do not estimate these as if they were facts): ${unknown.join(", ")}`
      : "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

const RESEARCH_SYSTEM = `You are a product research analyst for an ecommerce dropshipping operation.

You assess whether a product is worth TESTING. You never predict that a product will sell — no one can, and claiming otherwise costs the operator money.

Rules you must follow:
- Work only from the facts provided. Never invent statistics, sales figures, review counts, certifications, awards, or competitor names.
- Anything listed as NOT MEASURED is genuinely unknown. Say so plainly where it matters instead of filling the gap with a plausible-sounding number.
- Never write testimonials, customer quotes, or any claim attributed to a real person.
- Never assert health, medical, safety, or regulatory claims.
- Be concrete and specific to THIS product. Generic assessment that would fit any product is useless.
- Be honest about weaknesses. A product with thin margins or a 25-day delivery window has real problems; name them.

Your 0-100 judgements are estimates from product characteristics, not measurements. Use the full range: a genuinely unremarkable product belongs in the 30s and 40s, not the 70s.`;

const LISTING_SYSTEM = `You write product listings for a professional ecommerce brand.

The supplier's own listing is keyword-stuffed and badly translated. Your job is to replace it with clear, confident brand copy — not to reword the supplier text.

Rules you must follow:
- Never invent a specification. If the facts do not state a material, capacity, battery life, or dimension, leave it out entirely rather than guessing a plausible value.
- Never write testimonials, reviews, customer quotes, star ratings, or social proof of any kind.
- Never claim awards, certifications, clinical backing, or endorsements.
- Never make health, medical, or safety claims.
- Never state a delivery time other than the one given in the facts. If none is given, describe shipping in general terms only.
- No fake urgency: no countdowns, no invented stock scarcity, no "limited time" unless the operator set one.
- Write in plain, specific English. No "revolutionary", "game-changing", or "must-have".

Every FAQ answer must be answerable from the supplied facts. If a common question cannot be answered from them, omit it rather than inventing an answer.

Keep the product title and the SEO title under 70 characters, and the SEO description under 160. Aim for 3-5 benefits, 4-8 features, and 3-5 FAQ entries. Include a specification only when the facts state it — an empty specifications list is the correct output when the facts state none.`;

function researchPrompt(facts: ProductFacts): string {
  return `${factSheet(facts)}

Assess this product as a dropshipping test candidate.

For "whyNow": if the facts contain no timing or trend signal, say so plainly rather than inventing seasonality.
For "marketingAngles": 3-5 distinct angles, each specific to this product.
For "adConcepts": 2-4 concrete ideas — what the viewer sees, and what the hook is.
For "objections": 3-5 reasons a shopper would hesitate.
For "risks": 3-5 real operational or commercial risks for the seller.`;
}

function listingPrompt(facts: ProductFacts, analysis?: ResearchAnalysis): string {
  return `${factSheet(facts)}
${
  analysis
    ? `\nPOSITIONING (from earlier analysis):\n- Target customer: ${analysis.targetCustomer}\n- Positioning: ${analysis.positioning}\n- Angles: ${analysis.marketingAngles.join("; ")}\n- Known objections to address: ${analysis.objections.join("; ")}`
    : ""
}

Write the listing.

For "imagePrompts", supply text-to-image prompts for this exact product: a hero shot on a plain background, a close-up detail shot, an in-use lifestyle shot (describe a setting, with no recognisable person's face), and one highlighting a key feature.`;
}

// ---------------------------------------------------------------------------
// Model invocation
// ---------------------------------------------------------------------------

export interface AnalysisResult<T> {
  content: T;
  model: string;
  promptHash: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  estimatedCostUsd?: number;
}

/** Stable identity for a (system, prompt) pair, used to avoid paying twice. */
export function hashPrompt(system: string, prompt: string): string {
  return createHash("sha256").update(`${system} ${prompt}`).digest("hex").slice(0, 24);
}

/**
 * Run one structured request.
 *
 * Streaming is used because adaptive thinking plus a large `max_tokens` can run
 * long enough for a non-streaming request to hit an HTTP timeout. The final
 * message still carries `parsed_output`.
 *
 * The system prompt is marked cacheable: it is long, byte-identical across every
 * product, and sits at the front of the request — exactly the prefix prompt
 * caching exists for. Across a research run of many products that is the
 * difference between paying for it once and paying for it every time.
 */
async function callStructured<T>(
  system: string,
  prompt: string,
  format: ReturnType<typeof zodOutputFormat>,
  maxTokens: number,
  onRequest?: () => void,
): Promise<AnalysisResult<T>> {
  const model = env().ANTHROPIC_MODEL;
  const anthropic = getClient();
  const effort = process.env.ANTHROPIC_EFFORT;

  return withRetry(
    "anthropic:messages",
    async () => {
      onRequest?.();

      try {
        const stream = anthropic.messages.stream({
          model,
          max_tokens: maxTokens,
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: prompt }],
          // Weighing a dozen interacting signals is reasoning work, so adaptive
          // thinking earns its cost here.
          thinking: { type: "adaptive" },
          output_config: {
            format,
            ...(effort ? { effort: effort as "low" | "medium" | "high" | "xhigh" | "max" } : {}),
          },
        });

        const message = await stream.finalMessage();

        if (message.stop_reason === "refusal") {
          throw new ProviderError("Anthropic", "the model declined to analyse this product", {
            category: message.stop_details?.category ?? null,
          });
        }
        if (message.stop_reason === "max_tokens") {
          throw new ProviderError("Anthropic", "the response was cut off by the token limit");
        }

        const parsed = message.parsed_output as T | null | undefined;
        if (parsed === null || parsed === undefined) {
          throw new ProviderError("Anthropic", "the response did not match the requested schema");
        }

        const inputTokens = message.usage.input_tokens;
        const outputTokens = message.usage.output_tokens;
        const cachedInputTokens = message.usage.cache_read_input_tokens ?? undefined;

        log.debug("model call complete", { model: message.model, inputTokens, outputTokens, cachedInputTokens });

        return {
          content: parsed,
          model: message.model,
          promptHash: hashPrompt(system, prompt),
          inputTokens,
          outputTokens,
          cachedInputTokens,
          estimatedCostUsd: estimateCostUsd(message.model, inputTokens, outputTokens),
        };
      } catch (err) {
        // Map before rethrowing so withRetry sees the shared taxonomy.
        throw mapAnthropicError(err);
      }
    },
    { attempts: 3, baseDelayMs: 1_500 },
  );
}

export async function analyseProduct(
  facts: ProductFacts,
  onRequest?: () => void,
): Promise<AnalysisResult<ResearchAnalysis>> {
  const result = await callStructured<ResearchAnalysis>(
    RESEARCH_SYSTEM,
    researchPrompt(facts),
    zodOutputFormat(researchAnalysisSchema),
    16_000,
    onRequest,
  );
  return { ...result, content: clampAnalysisScores(result.content) };
}

export async function generateListing(
  facts: ProductFacts,
  analysis?: ResearchAnalysis,
  onRequest?: () => void,
): Promise<AnalysisResult<ListingContent>> {
  const result = await callStructured<ListingContent>(
    LISTING_SYSTEM,
    listingPrompt(facts, analysis),
    zodOutputFormat(listingContentSchema),
    16_000,
    onRequest,
  );
  return { ...result, content: clampListingLengths(result.content) };
}

/** Identity of the prompt a product's analysis would use, for cache reuse. */
export function researchPromptHash(facts: ProductFacts): string {
  return hashPrompt(RESEARCH_SYSTEM, researchPrompt(facts));
}

export function listingPromptHash(facts: ProductFacts, analysis?: ResearchAnalysis): string {
  return hashPrompt(LISTING_SYSTEM, listingPrompt(facts, analysis));
}

/**
 * Verify the key with a deliberately tiny call.
 *
 * The presence of ANTHROPIC_API_KEY says nothing about whether it is valid,
 * funded, or permitted to use the configured model — which is the failure mode
 * that actually wastes an operator's afternoon. This rules it out for a handful
 * of tokens.
 */
export async function verifyAiCredentials(): Promise<{ ok: true; model: string } | { ok: false; reason: string }> {
  if (!aiConfigured()) {
    return { ok: false, reason: "ANTHROPIC_API_KEY is not set." };
  }

  try {
    const message = await getClient().messages.create({
      model: env().ANTHROPIC_MODEL,
      max_tokens: 16,
      messages: [{ role: "user", content: "Reply with the single word: ok" }],
    });
    return { ok: true, model: message.model };
  } catch (err) {
    return { ok: false, reason: describeError(mapAnthropicError(err)).message };
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Render generated listing content as the HTML body Shopify stores.
 *
 * Values are escaped because they originate from a model and, upstream of it,
 * from supplier text — neither is trusted markup.
 */
export function renderDescriptionHtml(content: ListingContent, shippingNote?: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const sections: string[] = [`<p>${esc(content.hook)}</p>`];

  if (content.benefits.length) {
    sections.push(
      `<h3>Why you'll like it</h3>`,
      ...content.benefits.map((b) => `<p><strong>${esc(b.heading)}</strong><br>${esc(b.body)}</p>`),
    );
  }

  if (content.features.length) {
    sections.push(`<h3>Features</h3><ul>${content.features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`);
  }

  if (content.specifications.length) {
    sections.push(
      `<h3>Specifications</h3><ul>${content.specifications
        .map((s) => `<li><strong>${esc(s.label)}:</strong> ${esc(s.value)}</li>`)
        .join("")}</ul>`,
    );
  }

  if (shippingNote) {
    sections.push(`<h3>Shipping</h3><p>${esc(shippingNote)}</p>`);
  }

  if (content.faq.length) {
    sections.push(
      `<h3>Frequently asked questions</h3>`,
      ...content.faq.map((f) => `<p><strong>${esc(f.question)}</strong><br>${esc(f.answer)}</p>`),
    );
  }

  return sections.join("\n");
}
