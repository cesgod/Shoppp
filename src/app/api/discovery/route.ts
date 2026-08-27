import { z } from "zod";
import { handle, readJson } from "@/lib/api";
import { runDiscovery } from "@/lib/pipeline/discovery";
import { ValidationError } from "@/lib/errors";

// Research runs are long; allow well beyond the default serverless budget.
export const maxDuration = 300;

const schema = z.object({
  keywords: z.array(z.string().min(2).max(120)).min(1).max(20),
  categoryId: z.string().optional(),
  limitPerKeyword: z.number().int().min(1).max(60).optional(),
  minReanalysisHours: z.number().min(0).max(720).optional(),
  aiThreshold: z.number().min(0).max(100).optional(),
});

export async function POST(request: Request) {
  return handle("discovery", async () => {
    const parsed = schema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ValidationError("Invalid discovery parameters.", {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }

    return runDiscovery({ ...parsed.data, trigger: "manual" });
  });
}
