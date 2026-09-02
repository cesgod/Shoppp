"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PRODUCT_STATUSES } from "@/lib/enums";

/**
 * Primary actions for a product.
 *
 * Import reports every step it ran, including the ones that failed. A partial
 * import is a state the operator has to act on — the CJ connection can be
 * retried without recreating the Shopify product — so the step list stays on
 * screen rather than collapsing into "done".
 */
export function ProductActions({
  productId,
  status,
  alreadyImported,
  outOfStock,
  shopifyAdminUrl,
  cjConnected,
  aiConfigured,
  hasAnalysis,
}: {
  productId: string;
  status: string;
  alreadyImported: boolean;
  outOfStock: boolean;
  shopifyAdminUrl: string | null;
  cjConnected: boolean;
  aiConfigured: boolean;
  hasAnalysis: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [steps, setSteps] = useState<Array<{ step: string; status: string; detail: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function importProduct(publish: boolean) {
    setBusy("import");
    setError(null);
    setSteps(null);
    try {
      const response = await fetch(`/api/products/${productId}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publish }),
      });
      const payload = await response.json();

      if (!response.ok) {
        setError(payload?.error?.message ?? "Import failed.");
        return;
      }
      setSteps(payload.steps ?? []);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setBusy(null);
    }
  }

  async function analyze(force: boolean) {
    setBusy("analyze");
    setError(null);
    setSteps(null);
    try {
      const response = await fetch(`/api/products/${productId}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const payload = await response.json();

      if (!response.ok) {
        setError(payload?.error?.message ?? "Analysis failed.");
        return;
      }

      // Report what it cost and whether the score actually moved — a rerun
      // that changes nothing should look different from one that does.
      const parts: string[] = [];
      if (payload.reused) parts.push("Reused the stored analysis (no new API call).");
      else parts.push(`Analyzed with ${payload.model}.`);

      if (payload.newScore !== null && payload.previousScore !== null && payload.newScore !== payload.previousScore) {
        const delta = payload.newScore - payload.previousScore;
        parts.push(`Score ${payload.previousScore} → ${payload.newScore} (${delta > 0 ? "+" : ""}${delta.toFixed(1)}).`);
      }
      if (payload.rescoreSkipped) parts.push(payload.rescoreSkipped);
      if (typeof payload.estimatedCostUsd === "number") {
        parts.push(`Est. cost $${payload.estimatedCostUsd.toFixed(4)}.`);
      }

      setSteps([{ step: "AI analysis", status: "ok", detail: parts.join(" ") }]);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setBusy(null);
    }
  }

  async function sync() {
    setBusy("sync");
    setError(null);
    try {
      const response = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setError(payload?.error?.message ?? "Sync failed.");
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed.");
    } finally {
      setBusy(null);
    }
  }

  async function changeStatus(next: string) {
    setBusy("status");
    try {
      await fetch(`/api/products/${productId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next, note: "Set manually from the analysis page." }),
      });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 9 }}>
      {!alreadyImported ? (
        <>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => importProduct(false)}
            disabled={busy !== null || outOfStock}
            title={outOfStock ? "Out of stock at CJ — cannot be fulfilled." : undefined}
            style={{ width: "100%" }}
          >
            {busy === "import" ? "Importing…" : "Add to Shopify"}
          </button>
          <span className="subtle" style={{ fontSize: 10.5, textAlign: "center" }}>
            Creates a draft, maps variants and connects CJ. Nothing goes on sale until you publish.
          </span>
        </>
      ) : (
        <>
          {shopifyAdminUrl && (
            <a
              href={shopifyAdminUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary"
              style={{ width: "100%" }}
            >
              Open in Shopify
            </a>
          )}
          <button type="button" className="btn" onClick={sync} disabled={busy !== null} style={{ width: "100%" }}>
            {busy === "sync" ? "Syncing…" : "Sync stock from CJ"}
          </button>
          {!cjConnected && (
            <span style={{ fontSize: 10.5, color: "var(--warn)", textAlign: "center", fontWeight: 550 }}>
              Not connected to CJ — orders will not fulfil automatically.
            </span>
          )}
        </>
      )}

      <button
        type="button"
        className="btn"
        onClick={() => analyze(hasAnalysis)}
        disabled={busy !== null || !aiConfigured}
        style={{ width: "100%" }}
        title={
          aiConfigured
            ? hasAnalysis
              ? "Discard the stored analysis and generate a fresh one (makes a new API call)"
              : "Generate a written analysis and fold it into the score"
            : "Set ANTHROPIC_API_KEY to enable AI analysis"
        }
      >
        {busy === "analyze"
          ? "Analyzing…"
          : hasAnalysis
            ? "Regenerate AI analysis"
            : "Generate AI analysis"}
      </button>

      <select
        className="select"
        value={status}
        onChange={(e) => changeStatus(e.target.value)}
        disabled={busy !== null}
        aria-label="Product status"
        style={{ fontSize: 12 }}
      >
        {PRODUCT_STATUSES.map((value) => (
          <option key={value} value={value}>
            {value.replace(/_/g, " ").toLowerCase()}
          </option>
        ))}
      </select>

      {error && (
        <div style={{ fontSize: 11.5, color: "var(--bad)", fontWeight: 550 }}>{error}</div>
      )}

      {steps && (
        <div
          className="card"
          style={{ padding: 10, fontSize: 11.5, display: "flex", flexDirection: "column", gap: 5, textAlign: "left" }}
        >
          {steps.map((step) => (
            <div key={step.step}>
              <span
                style={{
                  fontWeight: 700,
                  color:
                    step.status === "ok"
                      ? "var(--good)"
                      : step.status === "failed"
                        ? "var(--bad)"
                        : "var(--text-subtle)",
                }}
              >
                {step.status === "ok" ? "✓" : step.status === "failed" ? "✕" : "○"} {step.step}
              </span>
              <div className="subtle" style={{ fontSize: 10.5 }}>
                {step.detail}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
