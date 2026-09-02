import { handle, readJson } from "@/lib/api";
import { generateAnalysis } from "@/lib/pipeline/analysis";

// Adaptive thinking on a reasoning task takes well beyond the default budget.
export const maxDuration = 300;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return handle("analyze", async () => {
    const body = await readJson<{ force?: unknown }>(request);
    // `force` regenerates even when an identical prompt was already answered,
    // which costs a fresh call — so it is opt-in, never the default.
    return generateAnalysis(id, { force: body.force === true });
  });
}
