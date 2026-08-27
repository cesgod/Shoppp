"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ProductCard } from "./ProductCard";
import type { ShelfDefinition } from "@/lib/queries";

/**
 * A titled row of product cards.
 *
 * Import runs from here so an operator can act on a card without opening the
 * detail page first. The result summary stays visible until dismissed, because
 * an import that partially succeeded (Shopify created, CJ connection failed) is
 * something the operator must actually read.
 */
export function ProductShelf({ shelf }: { shelf: ShelfDefinition }) {
  const router = useRouter();
  const [importing, setImporting] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function handleImport(productId: string) {
    setImporting(productId);
    setResult(null);
    try {
      const response = await fetch(`/api/products/${productId}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publish: false }),
      });
      const payload = await response.json();

      if (!response.ok) {
        setResult({ ok: false, message: payload?.error?.message ?? "Import failed." });
        return;
      }

      const failed = (payload.steps ?? []).filter((s: { status: string }) => s.status === "failed");
      setResult({
        ok: failed.length === 0,
        message:
          failed.length === 0
            ? `Created in Shopify as a draft with ${payload.variantsCreated} variants${payload.cjConnected ? " and connected to CJ." : ", but the CJ connection did not complete."}`
            : `Imported with ${failed.length} step(s) failing: ${failed.map((s: { step: string }) => s.step).join(", ")}. Open the product for details.`,
      });
      router.refresh();
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : "Import failed." });
    } finally {
      setImporting(null);
    }
  }

  return (
    <section>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 3 }}>
        <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 650, letterSpacing: "-0.01em" }}>{shelf.title}</h2>
        <span className="subtle" style={{ fontSize: 12 }}>
          {shelf.products.length}
        </span>
      </div>
      <p className="muted" style={{ margin: "0 0 12px", fontSize: 12.5 }}>
        {shelf.description}
      </p>

      {result && (
        <div
          className="card"
          style={{
            padding: "10px 14px",
            marginBottom: 12,
            fontSize: 12.5,
            borderColor: result.ok ? "var(--good)" : "var(--bad)",
            background: result.ok ? "var(--good-soft)" : "var(--bad-soft)",
            color: result.ok ? "var(--good)" : "var(--bad)",
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span>{result.message}</span>
          <button
            type="button"
            onClick={() => setResult(null)}
            style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontWeight: 700 }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(232px, 1fr))",
          gap: 14,
        }}
      >
        {shelf.products.map((product) => (
          <ProductCard
            key={product.id}
            product={product}
            onImport={handleImport}
            importing={importing === product.id}
          />
        ))}
      </div>
    </section>
  );
}
