import { z } from "zod";
import { handle, readJson } from "@/lib/api";
import { getAssumptions, saveAssumptions } from "@/lib/settings";
import { ValidationError } from "@/lib/errors";

const schema = z.object({
  targetMarkup: z.number().min(1).max(20).optional(),
  paymentFeePercent: z.number().min(0).max(20).optional(),
  paymentFeeFixed: z.number().min(0).max(10).optional(),
  platformFeePercent: z.number().min(0).max(20).optional(),
  adCostPercent: z.number().min(0).max(90).optional(),
  refundAllowancePercent: z.number().min(0).max(30).optional(),
  minAcceptableMargin: z.number().min(0).max(80).optional(),
  // ISO 3166-1 alpha-2.
  destinationCountry: z.string().regex(/^[A-Za-z]{2}$/).transform((v) => v.toUpperCase()).optional(),
  displayCurrency: z.string().regex(/^[A-Za-z]{3}$/).transform((v) => v.toUpperCase()).optional(),
});

export async function GET() {
  return handle("settings:get", async () => getAssumptions());
}

export async function POST(request: Request) {
  return handle("settings:save", async () => {
    const parsed = schema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ValidationError("Invalid settings.", {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }
    return saveAssumptions(parsed.data);
  });
}
