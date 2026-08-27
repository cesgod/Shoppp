import Link from "next/link";
import { prisma, parseJson } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Research run history.
 *
 * API-call accounting is shown per run so the cost of research stays visible
 * and the effect of caching is measurable.
 */
export default async function RunsPage() {
  const runs = await prisma.researchRun.findMany({
    orderBy: { startedAt: "desc" },
    take: 40,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-0.02em" }}>Research runs</h1>
        <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
          Every discovery run, what it found, and what it cost in API calls.
        </p>
      </div>

      {runs.length === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: "center" }}>
          <span className="muted">No research runs yet.</span>
        </div>
      ) : (
        <div className="card scroll-x">
          <table className="data">
            <thead>
              <tr>
                <th>Started</th>
                <th>Trigger</th>
                <th>Status</th>
                <th>Search terms</th>
                <th>Scored</th>
                <th>New</th>
                <th>Skipped</th>
                <th>CJ calls</th>
                <th>Cached</th>
                <th>AI calls</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const params = parseJson<{ keywords?: string[] }>(run.paramsJson, {});
                const errors = parseJson<string[]>(run.errorsJson, []);
                const tone =
                  run.status === "COMPLETED"
                    ? "good"
                    : run.status === "FAILED"
                      ? "bad"
                      : run.status === "PARTIAL"
                        ? "warn"
                        : "info";

                return (
                  <tr key={run.id}>
                    <td className="mono" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                      {run.startedAt.toISOString().slice(0, 16).replace("T", " ")}
                    </td>
                    <td className="muted">{run.trigger}</td>
                    <td>
                      <span className={`badge badge-${tone}`} title={errors.length ? errors.slice(0, 3).join(" · ") : undefined}>
                        {run.status.toLowerCase()}
                        {errors.length > 0 ? ` · ${errors.length} error${errors.length > 1 ? "s" : ""}` : ""}
                      </span>
                    </td>
                    <td className="muted" style={{ maxWidth: 220, fontSize: 12 }}>
                      {params.keywords?.join(", ") ?? "—"}
                    </td>
                    <td style={{ fontWeight: 600 }}>{run.productsScored}</td>
                    <td>{run.productsDiscovered}</td>
                    <td className="subtle">{run.productsSkipped}</td>
                    <td>{run.cjApiCalls}</td>
                    <td style={{ color: "var(--good)" }}>{run.cacheHits}</td>
                    <td>{run.aiApiCalls}</td>
                    <td className="subtle">
                      {run.durationMs !== null ? `${(run.durationMs / 1000).toFixed(1)}s` : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Link href="/" className="btn btn-sm" style={{ alignSelf: "flex-start" }}>
        Back to overview
      </Link>
    </div>
  );
}
