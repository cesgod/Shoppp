"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Launches a discovery run.
 *
 * A run makes real, metered API calls, so the form states what it is about to
 * do and reports what it actually spent when it finishes.
 */
export function DiscoveryLauncher({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [keywords, setKeywords] = useState("");
  const [limit, setLimit] = useState(12);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    const list = keywords
      .split(/[,\n]/)
      .map((k) => k.trim())
      .filter(Boolean);

    if (list.length === 0) {
      setError("Enter at least one search term.");
      return;
    }

    setRunning(true);
    setError(null);
    setOutcome(null);

    try {
      const response = await fetch("/api/discovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: list, limitPerKeyword: limit }),
      });
      const payload = await response.json();

      if (!response.ok) {
        setError(payload?.error?.message ?? "The discovery run failed.");
        return;
      }

      setOutcome(
        `Scored ${payload.scored} products (${payload.discovered} new, ${payload.skipped} skipped as recently analyzed). ` +
          `${payload.stats.apiCalls} CJ calls, ${payload.stats.cacheHits} served from cache.` +
          (payload.errors?.length ? ` ${payload.errors.length} product(s) failed.` : ""),
      );
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The discovery run failed.");
    } finally {
      setRunning(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => setOpen(true)}
        disabled={disabled}
        title={disabled ? "Connect CJdropshipping first." : "Search CJ for new product candidates"}
      >
        Find winning products
      </button>
    );
  }

  return (
    <div className="card" style={{ padding: 16, width: "min(460px, 100%)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <strong style={{ fontSize: 14 }}>New research run</strong>
        <button
          type="button"
          onClick={() => setOpen(false)}
          style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: 17 }}
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <label className="label" htmlFor="discovery-keywords">
        Search terms (one per line, or comma-separated)
      </label>
      <textarea
        id="discovery-keywords"
        className="input"
        rows={3}
        value={keywords}
        onChange={(e) => setKeywords(e.target.value)}
        placeholder={"posture corrector\nled strip light\ncar phone holder"}
        style={{ resize: "vertical", fontFamily: "inherit" }}
      />

      <div style={{ marginTop: 10 }}>
        <label className="label" htmlFor="discovery-limit">
          Products per term: {limit}
        </label>
        <input
          id="discovery-limit"
          type="range"
          min={4}
          max={40}
          step={2}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          style={{ width: "100%" }}
        />
      </div>

      <p className="subtle" style={{ fontSize: 11.5, margin: "10px 0" }}>
        Each product costs several CJ API calls. Products analyzed in the last 20 hours are skipped, and
        responses are cached, so repeat runs are much cheaper than the first.
      </p>

      {error && (
        <div style={{ fontSize: 12, color: "var(--bad)", marginBottom: 9, fontWeight: 550 }}>{error}</div>
      )}
      {outcome && (
        <div style={{ fontSize: 12, color: "var(--good)", marginBottom: 9, fontWeight: 550 }}>{outcome}</div>
      )}

      <button type="button" className="btn btn-primary" onClick={run} disabled={running} style={{ width: "100%" }}>
        {running ? "Researching… this can take a few minutes" : "Run discovery"}
      </button>
    </div>
  );
}
