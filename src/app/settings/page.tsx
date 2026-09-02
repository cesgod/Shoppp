import { integrationStatuses } from "@/lib/env";
import { getAssumptions } from "@/lib/settings";
import { AssumptionsForm } from "@/components/AssumptionsForm";
import { getAiSpendSummary } from "@/lib/pipeline/analysis";
import { WEIGHTS, COMPONENT_LABELS, COMPONENT_MEANING, type ComponentKey } from "@/lib/scoring/engine";

export const dynamic = "force-dynamic";

/**
 * Settings and setup.
 *
 * Integration status shows only whether a credential is present, never any part
 * of its value. The scoring weights are displayed read-only so the operator can
 * see exactly how the score is composed.
 */
export default async function SettingsPage() {
  const integrations = integrationStatuses();
  const [assumptions, aiSpend] = await Promise.all([getAssumptions(), getAiSpendSummary()]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 980 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-0.02em" }}>Settings</h1>
        <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
          Integrations, economics assumptions, and how the Winning Score is composed.
        </p>
      </div>

      <div className="card" style={{ padding: 18 }}>
        <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>Integrations</h2>
        <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>
          Credentials are read from environment variables and never stored in the database or shown here.
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {integrations.map((integration) => (
            <div
              key={integration.id}
              style={{
                display: "flex",
                gap: 13,
                alignItems: "flex-start",
                padding: "11px 13px",
                borderRadius: 8,
                background: "var(--surface-2)",
              }}
            >
              <span
                className={`badge badge-${integration.configured ? "good" : "warn"}`}
                style={{ marginTop: 1, flexShrink: 0 }}
              >
                {integration.configured ? "Connected" : "Not set"}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 620, fontSize: 13 }}>{integration.label}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 1 }}>
                  {integration.configured ? "Ready to use." : integration.impact}
                </div>
                <div className="subtle mono" style={{ fontSize: 11, marginTop: 3 }}>
                  {integration.requires.join(" · ")}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ padding: 18 }}>
        <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>AI usage</h2>
        <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>
          Written analysis and listing copy. Numeric scoring never calls the model, so this is the whole of the
          AI spend.
        </p>

        {aiSpend.analyses === 0 ? (
          <p className="subtle" style={{ margin: 0, fontSize: 12.5 }}>
            No analyses generated yet.
          </p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 14 }}>
            <SpendStat label="Analyses" value={String(aiSpend.analyses)} />
            <SpendStat label="Input tokens" value={aiSpend.inputTokens.toLocaleString()} />
            <SpendStat label="Output tokens" value={aiSpend.outputTokens.toLocaleString()} />
            <SpendStat
              label="Served from cache"
              value={aiSpend.cachedInputTokens.toLocaleString()}
              hint="Input tokens billed at the reduced cache rate"
            />
            <SpendStat
              label="Estimated cost"
              value={aiSpend.estimatedCostUsd !== null ? `$${aiSpend.estimatedCostUsd.toFixed(2)}` : "Unpriced"}
              hint={
                aiSpend.estimatedCostUsd !== null
                  ? `Estimate across ${aiSpend.pricedAnalyses} priced call(s), not a billing figure`
                  : "No rate is known for the configured model — set ANTHROPIC_RATE_OVERRIDE to estimate"
              }
            />
          </div>
        )}
      </div>

      <AssumptionsForm initial={assumptions} />

      <div className="card" style={{ padding: 18 }}>
        <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>How the Winning Score works</h2>
        <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>
          A transparent weighted model, not a black box. Components with no data are excluded and their weight
          is spread across the rest, so a missing signal widens the uncertainty rather than penalising the product.
        </p>

        <div className="scroll-x">
          <table className="data">
            <thead>
              <tr>
                <th>Component</th>
                <th style={{ width: 80 }}>Weight</th>
                <th>A high score means</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(WEIGHTS) as ComponentKey[])
                .sort((a, b) => WEIGHTS[b] - WEIGHTS[a])
                .map((key) => (
                  <tr key={key}>
                    <td style={{ fontWeight: 600 }}>{COMPONENT_LABELS[key]}</td>
                    <td className="mono">{(WEIGHTS[key] * 100).toFixed(0)}%</td>
                    <td className="muted">{COMPONENT_MEANING[key]}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <div style={{ marginTop: 15, paddingTop: 13, borderTop: "1px solid var(--border)" }}>
          <div className="eyebrow" style={{ marginBottom: 7 }}>Hard caps</div>
          <ul className="muted" style={{ margin: 0, paddingLeft: 17, fontSize: 12.5, display: "flex", flexDirection: "column", gap: 4 }}>
            <li>Negative net margin caps the score at 25.</li>
            <li>Net margin below your minimum caps it at 55.</li>
            <li>Zero supplier stock caps it at 20; fewer than 20 units caps it at 60.</li>
            <li>A delivery window beyond 30 days caps it at 60.</li>
          </ul>
          <p className="subtle" style={{ fontSize: 11.5, marginTop: 10, marginBottom: 0 }}>
            These encode the principle that fulfilment reality beats popularity — a product that cannot be
            shipped, stocked, or sold profitably is not an opportunity regardless of how well it trends.
          </p>
        </div>
      </div>
    </div>
  );
}

function SpendStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="eyebrow">{label}</div>
      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>{value}</div>
      {hint && (
        <div className="subtle" style={{ fontSize: 10.5, marginTop: 1 }}>
          {hint}
        </div>
      )}
    </div>
  );
}
