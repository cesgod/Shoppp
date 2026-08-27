import { handle, readJson } from "@/lib/api";
import { parseStatus, setStatus } from "@/lib/pipeline/lifecycle";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return handle("set-status", async () => {
    const body = await readJson<{ status?: unknown; note?: unknown }>(request);
    const status = parseStatus(body.status);
    const note = typeof body.note === "string" ? body.note.slice(0, 500) : undefined;

    // Operator-initiated, so the transition table is advisory here.
    return setStatus(id, status, note, true);
  });
}
