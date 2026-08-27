import { z } from "zod";
import { handle, readJson } from "@/lib/api";
import { importToShopify } from "@/lib/pipeline/import";
import { ValidationError } from "@/lib/errors";

export const maxDuration = 300;

const schema = z.object({
  publish: z.boolean().optional(),
  priceOverride: z.number().positive().max(100000).optional(),
  collectionTitle: z.string().max(120).optional(),
  reuseContent: z.boolean().optional(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return handle("import", async () => {
    const parsed = schema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ValidationError("Invalid import options.", {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }

    return importToShopify({ productId: id, ...parsed.data });
  });
}
