import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import { env, isConfigured } from "../env";
import { createLogger } from "../logger";
import { IntegrationNotConfiguredError, ProviderError } from "../errors";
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
 */

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!isConfigured("ai")) {
    throw new IntegrationNotConfiguredError("AI analysis", ["ANTHROPIC_API_KEY"]);
  }
  if (!client) {
    client = new Anthropic({ apiKey: env().ANTHROPIC_API_KEY!, maxRetries: 0 });
  }
  return client;
}

export function aiConfigured(): boolean {
  return isConfigured("ai");
}

// ---------------------------------------------------------------------------
// Research analysis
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
  /** Model's qualitative 0-100 judgements, used by appeal and risk. */
  scores: z.object({
    impulseBuy: z.number().min(0).max(100),
    problemSolving: z.number().min(0).max(100),
    differentiation: z.number().min(0).max(100),
    seasonality: z.number().min(0).max(100),
    marketSize: z.number().min(0).max(100),
    repeatPurchase: z.number().min(0).max(100),
    acquisitionDifficulty: z.number().min(0).max(100),
  }),
  scoreRationale: z.string(),
});

export type ResearchAnalysis = z.infer<typeof researchAnalysisSchema>;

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

/** Render only the facts we actually have, marking the rest as unknown. */
function factSheet(facts: ProductFacts): string {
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

const RESEARCH_SYSTEM = `You are a product research analyst for an ecommerce dropshipping operation.

You assess whether a product is worth TESTING. You never predict that a product will sell — no one can, and claiming otherwise costs the operator money.

Rules you must follow:
- Work only from the facts provided. Never invent statistics, sales figures, review counts, certifications, awards, or competitor names.
- Anything listed as NOT MEASURED is genuinely unknown. Say so plainly where it matters instead of filling the gap with a plausible-sounding number.
- Never write testimonials, customer quotes, or any claim attributed to a real person.
- Never assert health, medical, safety, or regulatory claims.
- Be concrete and specific to THIS product. Generic marketing copy that would fit any product is useless.
- Be honest about weaknesses. A product with thin margins or a 25-day delivery window has real problems; name them.

Your 0-100 judgements are estimates based on product characteristics, not measurements. Score them honestly, including low scores where deserved.

Respond with a single JSON object and nothing else.`;

function researchPrompt(facts: ProductFacts): string {
  return `${factSheet(facts)}

Assess this product as a dropshipping test candidate. Return JSON with exactly these keys:

{
  "summary": "2-3 sentences on what this product is and the opportunity, in plain language",
  "targetCustomer": "who specifically would buy this, and what situation prompts the purchase",
  "whyItCouldSell": "the concrete case for testing it, grounded in the facts above",
  "whyNow": "why this moment is or is not favourable; say plainly if there is no timing signal in the data",
  "marketingAngles": ["3-5 distinct angles, each specific to this product"],
  "adConcepts": ["2-4 concrete ad ideas: what the viewer sees and what the hook is"],
  "objections": ["3-5 reasons a shopper would hesitate"],
  "risks": ["3-5 real operational or commercial risks for the seller"],
  "positioning": "one sentence on how to position it against alternatives",
  "scores": {
    "impulseBuy": 0-100,
    "problemSolving": 0-100,
    "differentiation": 0-100,
    "seasonality": 0-100,
    "marketSize": 0-100,
    "repeatPurchase": 0-100,
    "acquisitionDifficulty": 0-100
  },
  "scoreRationale": "2-3 sentences justifying the numbers above"
}`;
}

export interface AnalysisResult<T> {
  content: T;
  model: string;
  promptHash: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** Extract a JSON object from a model response that may wrap it in prose or fences. */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Fall back to the outermost braces.
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new ProviderError("Anthropic", "the model response did not contain valid JSON");
  }
}

async function callModel(system: string, prompt: string, maxTokens: number, onRequest?: () => void) {
  const model = env().ANTHROPIC_MODEL;
  const anthropic = getClient();

  return withRetry(
    "anthropic:messages",
    async () => {
      onRequest?.();
      const response = await anthropic.messages.create({
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: prompt }],
      });

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("\n");

      return {
        text,
        model: response.model,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      };
    },
    { attempts: 3, baseDelayMs: 1_500 },
  );
}

export async function analyseProduct(
  facts: ProductFacts,
  onRequest?: () => void,
): Promise<AnalysisResult<ResearchAnalysis>> {
  const prompt = researchPrompt(facts);
  const promptHash = createHash("sha256").update(RESEARCH_SYSTEM + prompt).digest("hex").slice(0, 24);

  const response = await callModel(RESEARCH_SYSTEM, prompt, 3000, onRequest);

  const parsed = researchAnalysisSchema.safeParse(extractJson(response.text));
  if (!parsed.success) {
    log.warn("analysis did not match the expected shape", { issues: parsed.error.issues.length });
    throw new ProviderError("Anthropic", "the analysis response did not match the expected schema");
  }

  return {
    content: parsed.data,
    model: response.model,
    promptHash,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
  };
}

// ---------------------------------------------------------------------------
// Listing generation
// ---------------------------------------------------------------------------

export const listingContentSchema = z.object({
  title: z.string().min(3).max(255),
  /** Short marketing paragraph opening the description. */
  hook: z.string(),
  benefits: z.array(z.object({ heading: z.string(), body: z.string() })),
  features: z.array(z.string()),
  specifications: z.array(z.object({ label: z.string(), value: z.string() })),
  faq: z.array(z.object({ question: z.string(), answer: z.string() })),
  seoTitle: z.string().max(70),
  seoDescription: z.string().max(320),
  tags: z.array(z.string()),
  productType: z.string(),
  collectionSuggestion: z.string(),
  imagePrompts: z.array(z.object({ role: z.string(), prompt: z.string() })),
});

export type ListingContent = z.infer<typeof listingContentSchema>;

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

Respond with a single JSON object and nothing else.`;

function listingPrompt(facts: ProductFacts, analysis?: ResearchAnalysis): string {
  return `${factSheet(facts)}
${
  analysis
    ? `\nPOSITIONING (from earlier analysis):\n- Target customer: ${analysis.targetCustomer}\n- Positioning: ${analysis.positioning}\n- Angles: ${analysis.marketingAngles.join("; ")}\n- Known objections to address: ${analysis.objections.join("; ")}`
    : ""
}

Write the listing. Return JSON with exactly these keys:

{
  "title": "a clean, specific product title — brand-appropriate, not keyword-stuffed, under 70 characters if possible",
  "hook": "one short paragraph (2-3 sentences) opening the product description",
  "benefits": [{"heading": "short benefit heading", "body": "1-2 sentences"}],
  "features": ["concrete feature statements drawn only from the facts"],
  "specifications": [{"label": "e.g. Material", "value": "only if stated in the facts"}],
  "faq": [{"question": "...", "answer": "answerable from the facts alone"}],
  "seoTitle": "under 70 characters",
  "seoDescription": "under 160 characters, describes the product honestly",
  "tags": ["6-12 lowercase tags"],
  "productType": "a single product type, e.g. Kitchen Gadgets",
  "collectionSuggestion": "a storefront collection this belongs in",
  "imagePrompts": [
    {"role": "hero", "prompt": "a text-to-image prompt for clean ecommerce photography of this exact product on a plain background"},
    {"role": "detail", "prompt": "close-up detail shot prompt"},
    {"role": "lifestyle", "prompt": "in-use lifestyle shot prompt — describe a setting and use, with no recognisable person's face"},
    {"role": "feature", "prompt": "a prompt for an image highlighting a key feature"}
  ]
}

Aim for 3-5 benefits, 4-8 features, and 3-5 FAQ entries. Include a specification only when the facts state it.`;
}

export async function generateListing(
  facts: ProductFacts,
  analysis?: ResearchAnalysis,
  onRequest?: () => void,
): Promise<AnalysisResult<ListingContent>> {
  const prompt = listingPrompt(facts, analysis);
  const promptHash = createHash("sha256").update(LISTING_SYSTEM + prompt).digest("hex").slice(0, 24);

  const response = await callModel(LISTING_SYSTEM, prompt, 4000, onRequest);

  const parsed = listingContentSchema.safeParse(extractJson(response.text));
  if (!parsed.success) {
    log.warn("listing content did not match the expected shape", { issues: parsed.error.issues.length });
    throw new ProviderError("Anthropic", "the listing response did not match the expected schema");
  }

  return {
    content: parsed.data,
    model: response.model,
    promptHash,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
  };
}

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
    sections.push(
      `<h3>Features</h3><ul>${content.features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`,
    );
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
