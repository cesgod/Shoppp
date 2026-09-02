import Link from "next/link";
import { notFound } from "next/navigation";
import { getProductDetail } from "@/lib/queries";
import { getAssumptions } from "@/lib/settings";
import { calculateProfit } from "@/lib/economics/calculator";
import { COMPONENT_LABELS, COMPONENT_MEANING, scoreBand, type ComponentKey } from "@/lib/scoring/engine";
import { ScoreBar, ScoreRing } from "@/components/ScoreIndicator";
import { StatusBadge, StockBadge } from "@/components/StatusBadge";
import { ProductCharts } from "@/components/ProductCharts";
import { ProductActions } from "@/components/ProductActions";
import { ProfitTable } from "@/components/ProfitTable";
import { AiAnalysisPanel } from "@/components/AiAnalysisPanel";
import { isConfigured } from "@/lib/env";
import type { ResearchAnalysis } from "@/lib/ai/analyst";

export const dynamic = "force-dynamic";

const COMPONENT_ORDER: ComponentKey[] = [
  "demand",
  "trend",
  "margin",
  "appeal",
  "shipping",
  "availability",
  "competition",
  "saturation",
  "risk",
];

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const detail = await getProductDetail(id);
  if (!detail) notFound();

  const { product, latestScore, breakdown, research, researchModel, images } = detail;
  const assumptions = await getAssumptions();
  const band = scoreBand(product.latestScore ?? 0);

  const analysis = research as ResearchAnalysis | null;

  // Recompute the profit breakdown so the page reflects current assumptions
  // rather than whatever they were when the product was last scored.
  const profit =
    product.unitCost !== null
      ? calculateProfit(
          { unitCost: product.unitCost, shippingCost: product.shippingCost ?? undefined },
          assumptions,
        )
      : null;

  const reportedStock = (product.cjProduct?.variants ?? [])
    .map((v) => v.inventoryQty)
    .filter((q): q is number => typeof q === "number");
  const totalStock = reportedStock.length > 0 ? reportedStock.reduce((a, b) => a + b, 0) : null;

  const components = breakdown.components ?? {};

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
        <Link href="/" className="muted">
          Overview
        </Link>
        <span className="subtle">/</span>
        <span className="muted">{product.category ?? "Uncategorised"}</span>
      </div>

      {/* --- Header ---------------------------------------------------- */}
      <div className="card" style={{ padding: 20 }}>
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
          <div style={{ width: 220, flexShrink: 0 }}>
            <div
              style={{
                aspectRatio: "1 / 1",
                background: "var(--surface-2)",
                borderRadius: 8,
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={images[0]} alt={product.title} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              ) : (
                <span className="subtle" style={{ fontSize: 12 }}>No image</span>
              )}
            </div>
            {images.length > 1 && (
              <div style={{ display: "flex", gap: 6, marginTop: 6, overflowX: "auto" }}>
                {images.slice(1, 6).map((url) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={url}
                    src={url}
                    alt=""
                    style={{
                      width: 40,
                      height: 40,
                      objectFit: "cover",
                      borderRadius: 5,
                      border: "1px solid var(--border)",
                      flexShrink: 0,
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <div style={{ flex: 1, minWidth: 280 }}>
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 9 }}>
              <StatusBadge status={product.status} />
              <StockBadge outOfStock={product.outOfStock} quantity={totalStock} />
              {latestScore && (
                <span className="badge badge-neutral" title="Share of the score backed by real observations">
                  {Math.round(latestScore.dataCoverage * 100)}% data coverage
                </span>
              )}
            </div>

            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, lineHeight: 1.3, letterSpacing: "-0.015em" }}>
              {product.title}
            </h1>

            {product.alert && (
              <div
                className="card"
                style={{
                  marginTop: 11,
                  padding: "9px 12px",
                  fontSize: 12.5,
                  background: "var(--bad-soft)",
                  borderColor: "var(--bad)",
                  color: "var(--bad)",
                  fontWeight: 550,
                }}
              >
                {product.alert}
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                gap: 12,
                marginTop: 16,
              }}
            >
              <Fact label="CJ cost" value={product.unitCost !== null ? `$${product.unitCost.toFixed(2)}` : "—"} />
              <Fact
                label="Shipping"
                value={product.shippingCost !== null ? `$${product.shippingCost.toFixed(2)}` : "Not quoted"}
              />
              <Fact
                label="Sell at"
                value={profit ? `$${profit.recommendedPrice.toFixed(2)}` : "—"}
                emphasis
              />
              <Fact
                label="Est. net profit"
                value={profit ? `$${profit.netProfit.toFixed(2)}` : "—"}
                tone={profit && profit.netProfit > 0 ? "good" : profit ? "bad" : undefined}
              />
              <Fact label="Margin" value={profit ? `${profit.netMarginPercent.toFixed(1)}%` : "—"} />
              <Fact label="Variants" value={String(product.cjProduct?.variants.length ?? 0)} />
            </div>

            <div style={{ marginTop: 14, display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11.5 }}>
              <span className="subtle mono">CJ product: {product.cjProduct?.cjProductId ?? "—"}</span>
              {product.cjProduct?.sku && <span className="subtle mono">SKU: {product.cjProduct.sku}</span>}
              {product.cjProduct?.supplierName && (
                <span className="subtle">Supplier: {product.cjProduct.supplierName}</span>
              )}
            </div>
          </div>

          <div
            style={{
              width: 200,
              flexShrink: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 14,
              paddingLeft: 20,
              borderLeft: "1px solid var(--border)",
            }}
          >
            <ScoreRing
              score={product.latestScore ?? 0}
              size={104}
              confidence={latestScore?.confidence}
              showBand
            />
            <ProductActions
              productId={product.id}
              status={product.status}
              alreadyImported={Boolean(product.shopifyProduct)}
              outOfStock={product.outOfStock}
              shopifyAdminUrl={
                product.shopifyProduct
                  ? `https://${product.shopifyProduct.shopDomain}/admin/products/${product.shopifyProduct.shopifyProductId.split("/").pop()}`
                  : null
              }
              cjConnected={product.shopifyProduct?.cjConnected ?? false}
              aiConfigured={isConfigured("ai")}
              hasAnalysis={analysis !== null}
            />
          </div>
        </div>
      </div>

      {/* --- Fulfilment status ----------------------------------------- */}
      {product.shopifyProduct && (
        <FulfilmentPanel shopifyProduct={product.shopifyProduct} />
      )}

      {/* --- Score breakdown -------------------------------------------- */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(330px, 1fr))", gap: 16 }}>
        <div className="card" style={{ padding: 18 }}>
          <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>Score breakdown</h2>
          <p className="muted" style={{ margin: "0 0 15px", fontSize: 12 }}>
            {band.label} · components with no data are excluded and their weight redistributed, never scored zero.
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
            {COMPONENT_ORDER.map((key) => (
              <ScoreBar
                key={key}
                label={COMPONENT_LABELS[key]}
                value={components[key]?.value ?? null}
                hint={COMPONENT_MEANING[key]}
              />
            ))}
          </div>

          {breakdown.gates && breakdown.gates.length > 0 && (
            <div
              style={{
                marginTop: 15,
                paddingTop: 13,
                borderTop: "1px solid var(--border)",
              }}
            >
              <div className="eyebrow" style={{ marginBottom: 7 }}>
                Caps applied
              </div>
              {breakdown.gates.map((gate) => (
                <div key={gate.rule} style={{ fontSize: 12, marginBottom: 6 }}>
                  <strong style={{ color: "var(--warn)" }}>{gate.rule}</strong>
                  <span className="muted"> — capped at {gate.cap}. {gate.reason}</span>
                </div>
              ))}
              {breakdown.rawTotal !== undefined && (
                <div className="subtle" style={{ fontSize: 11.5, marginTop: 5 }}>
                  Score before caps: {breakdown.rawTotal.toFixed(1)}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card" style={{ padding: 18 }}>
          <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>Why each component scored that way</h2>
          <p className="muted" style={{ margin: "0 0 14px", fontSize: 12 }}>
            Every judgement traces back to the data behind it.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
            {COMPONENT_ORDER.map((key) => {
              const component = components[key];
              if (!component) return null;
              const unavailable = component.value === null;
              return (
                <div key={key} style={{ fontSize: 12.2 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>{COMPONENT_LABELS[key]}</strong>
                    <span className="subtle" style={{ fontSize: 11 }}>
                      {unavailable ? "excluded" : `weight ${(component.effectiveWeight * 100).toFixed(0)}%`}
                    </span>
                  </div>
                  <div className={unavailable ? "subtle" : "muted"} style={{ marginTop: 1 }}>
                    {component.explanation}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* --- Charts ------------------------------------------------------ */}
      <ProductCharts
        scoreHistory={detail.product.scores
          .slice()
          .reverse()
          .map((s) => ({
            date: s.createdAt.toISOString().slice(0, 10),
            total: s.total,
            margin: s.margin,
            demand: s.demand,
            competition: s.competition,
          }))}
        trendPoints={product.trendPoints.map((p) => ({
          date: p.periodStart.toISOString().slice(0, 10),
          value: p.value,
        }))}
        components={COMPONENT_ORDER.map((key) => ({
          component: COMPONENT_LABELS[key],
          value: components[key]?.value ?? null,
        }))}
      />

      {/* --- Profit calculator -------------------------------------------- */}
      {profit && <ProfitTable profit={profit} />}

      {/* --- AI analysis --------------------------------------------------- */}
      <AiAnalysisPanel analysis={analysis} model={researchModel} />

      {/* --- Variants ------------------------------------------------------ */}
      {product.cjProduct && product.cjProduct.variants.length > 0 && (
        <div className="card" style={{ padding: 18 }}>
          <h2 style={{ margin: "0 0 13px", fontSize: 15, fontWeight: 650 }}>
            Variants ({product.cjProduct.variants.length})
          </h2>
          <div className="scroll-x">
            <table className="data">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Variant</th>
                  <th>CJ cost</th>
                  <th>Stock</th>
                  <th>CJ variant ID</th>
                  <th>Shopify mapping</th>
                </tr>
              </thead>
              <tbody>
                {product.cjProduct.variants.map((variant) => {
                  const mapping = product.shopifyProduct?.variants.find(
                    (sv) => sv.mapping?.cjVariantVid === variant.cjVariantId,
                  );
                  return (
                    <tr key={variant.id}>
                      <td className="mono">{variant.variantSku ?? "—"}</td>
                      <td>{variant.variantName ?? "—"}</td>
                      <td>{variant.cost !== null ? `$${variant.cost.toFixed(2)}` : "—"}</td>
                      <td>
                        {variant.inventoryQty === null ? (
                          <span className="subtle">unknown</span>
                        ) : variant.inventoryQty === 0 ? (
                          <span style={{ color: "var(--bad)", fontWeight: 600 }}>0</span>
                        ) : (
                          variant.inventoryQty
                        )}
                      </td>
                      <td className="mono subtle" style={{ fontSize: 11 }}>
                        {variant.cjVariantId.slice(0, 16)}
                      </td>
                      <td>
                        {mapping ? (
                          <span className="badge badge-good">Mapped</span>
                        ) : (
                          <span className="subtle" style={{ fontSize: 12 }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* --- Activity ------------------------------------------------------ */}
      {product.events.length > 0 && (
        <div className="card" style={{ padding: 18 }}>
          <h2 style={{ margin: "0 0 12px", fontSize: 15, fontWeight: 650 }}>Activity</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {product.events.map((event) => (
              <div key={event.id} style={{ display: "flex", gap: 10, fontSize: 12.2, alignItems: "baseline" }}>
                <span className="subtle mono" style={{ fontSize: 11, flexShrink: 0, width: 108 }}>
                  {event.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                </span>
                <span
                  style={{
                    color:
                      event.level === "error"
                        ? "var(--bad)"
                        : event.level === "warning"
                          ? "var(--warn)"
                          : "var(--text-muted)",
                  }}
                >
                  {event.message}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Fact({
  label,
  value,
  tone,
  emphasis,
}: {
  label: string;
  value: string;
  tone?: "good" | "bad";
  emphasis?: boolean;
}) {
  return (
    <div>
      <div className="eyebrow">{label}</div>
      <div
        style={{
          fontSize: emphasis ? 17 : 15,
          fontWeight: 700,
          marginTop: 2,
          color: tone === "good" ? "var(--good)" : tone === "bad" ? "var(--bad)" : "var(--text)",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function FulfilmentPanel({
  shopifyProduct,
}: {
  shopifyProduct: NonNullable<Awaited<ReturnType<typeof getProductDetail>>>["product"]["shopifyProduct"];
}) {
  if (!shopifyProduct) return null;

  const mapped = shopifyProduct.variants.filter((v) => v.mapping).length;
  const steps = [
    { label: "Product created", done: true },
    { label: `${shopifyProduct.variants.length} variants created`, done: shopifyProduct.variants.length > 0 },
    { label: `${mapped} variants mapped to CJ`, done: mapped > 0 },
    { label: "CJ product connected", done: shopifyProduct.cjConnected },
    { label: "Published", done: shopifyProduct.status === "ACTIVE" },
  ];

  return (
    <div className="card" style={{ padding: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Fulfilment status</h2>
        <span className={`badge badge-${shopifyProduct.cjConnected && shopifyProduct.status === "ACTIVE" ? "good" : "warn"}`}>
          {shopifyProduct.cjConnected && shopifyProduct.status === "ACTIVE"
            ? "Ready to sell"
            : shopifyProduct.cjConnected
              ? "Connected, not published"
              : "Not connected to CJ"}
        </span>
      </div>

      <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 13 }}>
        {steps.map((step) => (
          <div key={step.label} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
            <span style={{ color: step.done ? "var(--good)" : "var(--text-subtle)", fontWeight: 700 }}>
              {step.done ? "✓" : "○"}
            </span>
            <span className={step.done ? undefined : "subtle"}>{step.label}</span>
          </div>
        ))}
      </div>

      {shopifyProduct.syncError && (
        <div style={{ marginTop: 12, fontSize: 12.2, color: "var(--bad)" }}>
          Last sync error: {shopifyProduct.syncError}
        </div>
      )}
    </div>
  );
}
