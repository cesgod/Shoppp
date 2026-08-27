import { STATUS_META, isProductStatus } from "@/lib/enums";

/** Lifecycle status pill. Unknown values render neutrally rather than throwing. */
export function StatusBadge({ status }: { status: string }) {
  if (!isProductStatus(status)) {
    return <span className="badge badge-neutral">{status}</span>;
  }
  const meta = STATUS_META[status];
  return (
    <span className={`badge badge-${meta.tone}`} title={meta.description}>
      {meta.label}
    </span>
  );
}

/** Stock indicator driven by the supplier's reported quantity. */
export function StockBadge({ outOfStock, quantity }: { outOfStock: boolean; quantity?: number | null }) {
  if (outOfStock) return <span className="badge badge-bad">Out of stock</span>;
  if (quantity === null || quantity === undefined) {
    return (
      <span className="badge badge-neutral" title="CJ did not report a stock level for this product.">
        Stock unknown
      </span>
    );
  }
  if (quantity < 20) return <span className="badge badge-warn">Low stock · {quantity}</span>;
  return <span className="badge badge-good">In stock · {quantity}</span>;
}

/** Score movement since the previous research run. */
export function TrendDelta({ delta }: { delta: number | null | undefined }) {
  if (delta === null || delta === undefined || Math.abs(delta) < 0.5) {
    return <span className="subtle" style={{ fontSize: 12 }}>—</span>;
  }
  const rising = delta > 0;
  return (
    <span style={{ fontSize: 12, fontWeight: 650, color: rising ? "var(--good)" : "var(--bad)" }}>
      {rising ? "▲" : "▼"} {Math.abs(delta).toFixed(1)}
    </span>
  );
}
