import type { ProfitResult } from "@/lib/economics/calculator";

/**
 * Profit calculator readout.
 *
 * Every line states its own basis, and the assumptions are printed underneath,
 * so the figure can be argued with rather than merely believed. Estimates are
 * labelled as estimates.
 */
export function ProfitTable({ profit }: { profit: ProfitResult }) {
  const { assumptions } = profit;

  return (
    <div className="card" style={{ padding: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Profit calculator</h2>
        <span className="subtle" style={{ fontSize: 11.5 }}>
          Estimates from the assumptions below — not a forecast of sales.
        </span>
      </div>

      {profit.warnings.map((warning) => (
        <div
          key={warning}
          style={{
            marginTop: 11,
            padding: "8px 11px",
            borderRadius: 7,
            background: "var(--warn-soft)",
            color: "var(--warn)",
            fontSize: 12.2,
            fontWeight: 550,
          }}
        >
          {warning}
        </div>
      ))}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 20, marginTop: 15 }}>
        <div className="scroll-x">
          <table className="data">
            <tbody>
              {profit.lines.map((line) => (
                <tr key={line.label}>
                  <td style={{ paddingLeft: 0 }}>
                    <div style={{ fontWeight: 550 }}>{line.label}</div>
                    <div className="subtle" style={{ fontSize: 11 }}>
                      {line.basis}
                    </div>
                  </td>
                  <td
                    style={{
                      textAlign: "right",
                      paddingRight: 0,
                      fontWeight: 650,
                      whiteSpace: "nowrap",
                      color: line.kind === "revenue" ? "var(--text)" : "var(--text-muted)",
                    }}
                  >
                    {line.amount < 0 ? "−" : ""}${Math.abs(line.amount).toFixed(2)}
                  </td>
                </tr>
              ))}
              <tr>
                <td style={{ paddingLeft: 0, fontWeight: 700 }}>Estimated net profit per order</td>
                <td
                  style={{
                    textAlign: "right",
                    paddingRight: 0,
                    fontWeight: 800,
                    fontSize: 15,
                    color: profit.netProfit > 0 ? "var(--good)" : "var(--bad)",
                  }}
                >
                  ${profit.netProfit.toFixed(2)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Stat label="Gross profit" value={`$${profit.grossProfit.toFixed(2)}`} sub={`${profit.grossMarginPercent.toFixed(1)}% gross margin`} />
          <Stat
            label="Net margin"
            value={`${profit.netMarginPercent.toFixed(1)}%`}
            sub={
              profit.netMarginPercent < assumptions.minAcceptableMargin
                ? `Below your ${assumptions.minAcceptableMargin}% floor`
                : `Above your ${assumptions.minAcceptableMargin}% floor`
            }
            tone={profit.netMarginPercent < assumptions.minAcceptableMargin ? "bad" : "good"}
          />
          <Stat
            label="Break-even price"
            value={Number.isFinite(profit.breakEvenPrice) ? `$${profit.breakEvenPrice.toFixed(2)}` : "Unreachable"}
            sub="Below this price the product loses money"
          />
          <Stat
            label="Max ad spend per order"
            value={`$${profit.maxAdSpendPerOrder.toFixed(2)}`}
            sub="Spend above this and the order is unprofitable"
          />
        </div>
      </div>

      <details style={{ marginTop: 16, paddingTop: 13, borderTop: "1px solid var(--border)" }}>
        <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
          Assumptions used ({assumptions.displayCurrency}, shipping to {assumptions.destinationCountry})
        </summary>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: 9,
            marginTop: 11,
            fontSize: 12,
          }}
        >
          <Assumption label="Target markup" value={`${assumptions.targetMarkup}×`} />
          <Assumption label="Payment fees" value={`${assumptions.paymentFeePercent}% + $${assumptions.paymentFeeFixed.toFixed(2)}`} />
          <Assumption label="Platform fees" value={`${assumptions.platformFeePercent}%`} />
          <Assumption label="Advertising allowance" value={`${assumptions.adCostPercent}% of price`} />
          <Assumption label="Refund allowance" value={`${assumptions.refundAllowancePercent}% of price`} />
          <Assumption label="Minimum acceptable margin" value={`${assumptions.minAcceptableMargin}%`} />
        </div>
        <p className="subtle" style={{ fontSize: 11.5, marginTop: 10, marginBottom: 0 }}>
          Change these in Settings. The advertising allowance is a planning figure, not a measured cost per
          acquisition — your real CPA is only known once you have run traffic.
        </p>
      </details>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "good" | "bad" }) {
  return (
    <div>
      <div className="eyebrow">{label}</div>
      <div
        style={{
          fontSize: 19,
          fontWeight: 700,
          marginTop: 1,
          color: tone === "good" ? "var(--good)" : tone === "bad" ? "var(--bad)" : "var(--text)",
        }}
      >
        {value}
      </div>
      <div className="subtle" style={{ fontSize: 11 }}>
        {sub}
      </div>
    </div>
  );
}

function Assumption({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
      <span className="subtle">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
