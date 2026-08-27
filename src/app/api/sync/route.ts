import { handle, readJson } from "@/lib/api";
import { detectMomentumLoss, runSync } from "@/lib/pipeline/sync";

export const maxDuration = 300;

export async function POST(request: Request) {
  return handle("sync", async () => {
    const body = await readJson<{ productId?: string; syncPrices?: boolean }>(request);

    const result = await runSync({
      productId: typeof body.productId === "string" ? body.productId : undefined,
      syncPrices: body.syncPrices === true,
    });
    const slipping = await detectMomentumLoss();

    return { ...result, losingMomentum: slipping };
  });
}
