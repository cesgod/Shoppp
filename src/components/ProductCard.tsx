"use client";

import Link from "next/link";
import { ScoreRing } from "./ScoreIndicator";
import { StatusBadge, StockBadge, TrendDelta } from "./StatusBadge";
import type { ProductSummary } from "@/lib/queries";

/**
 * Product card for the dashboard shelves.
 *
 * Shows the economics beside the score, because the score alone does not tell
 * an operator whether a product is worth their money. Every money figure that
 * has no value renders as "—" rather than "$0.00".
 */

function money(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `$${value.toFixed(2)}`;
}

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${value.toFixed(0)}%`;
}

export function ProductCard({
  product,
  onImport,
  importing,
}: {
  product: ProductSummary;
  onImport?: (id: string) => void;
  importing?: boolean;
}) {
  const canImport = !product.shopifyProductId && !product.outOfStock;

  return (
    <div className="card card-hover" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <Link href={`/products/${product.id}`} style={{ display: "block" }}>
        <div
          style={{
            aspectRatio: "1 / 1",
            background: "var(--surface-2)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          {product.imageUrl ? (
            // Supplier CDN hosts vary; a plain <img> avoids a loader round-trip
            // and degrades gracefully when a host is unreachable.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={product.imageUrl}
              alt={product.title}
              loading="lazy"
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
            />
          ) : (
            <span className="subtle" style={{ fontSize: 12 }}>
              No image
            </span>
          )}
        </div>
      </Link>

      <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Link href={`/products/${product.id}`}>
              <h3
                style={{
                  margin: 0,
                  fontSize: 14,
                  fontWeight: 600,
                  lineHeight: 1.35,
                  display: "-webkit-box",
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
                title={product.title}
              >
                {product.title}
              </h3>
            </Link>
            <div style={{ display: "flex", gap: 6, marginTop: 7, flexWrap: "wrap" }}>
              <StatusBadge status={product.status} />
              <StockBadge outOfStock={product.outOfStock} quantity={product.totalInventory} />
            </div>
          </div>
          <ScoreRing score={product.latestScore ?? 0} size={54} confidence={product.confidence ?? undefined} />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, 1fr)",
            gap: "7px 12px",
            fontSize: 12,
            paddingTop: 11,
            borderTop: "1px solid var(--border)",
          }}
        >
          <Metric label="CJ cost" value={money(product.unitCost)} />
          <Metric label="Sell at" value={money(product.recommendedPrice)} />
          <Metric label="Est. profit" value={money(product.estimatedProfit)} tone="good" />
          <Metric label="Margin" value={percent(product.estimatedMargin)} />
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
          <span className="subtle mono" title="CJ product ID">
            {product.cjProductId ? `CJ ${product.cjProductId.slice(0, 12)}` : "No CJ link"}
          </span>
          <TrendDelta delta={product.scoreDelta} />
        </div>

        <div style={{ display: "flex", gap: 7, marginTop: "auto" }}>
          <Link href={`/products/${product.id}`} className="btn btn-sm" style={{ flex: 1 }}>
            Analyze
          </Link>
          {product.shopifyProductId ? (
            <span className="btn btn-sm" style={{ flex: 1, opacity: 0.7, cursor: "default" }}>
              In Shopify
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ flex: 1 }}
              disabled={!canImport || importing}
              onClick={() => onImport?.(product.id)}
              title={product.outOfStock ? "Out of stock at CJ — cannot be fulfilled." : "Create this product in Shopify"}
            >
              {importing ? "Importing…" : "Add to Shopify"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "good" }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
      <span className="subtle">{label}</span>
      <span
        style={{
          fontWeight: 650,
          color: tone === "good" && value !== "—" ? "var(--good)" : "var(--text)",
        }}
      >
        {value}
      </span>
    </div>
  );
}
