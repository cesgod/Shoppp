import type { ResearchAnalysis } from "@/lib/ai/analyst";

/**
 * Written analysis from the AI step.
 *
 * The panel is explicit that this is a model's assessment of supplied facts,
 * not measured data, and it renders nothing at all rather than filler when the
 * step has not run.
 */
export function AiAnalysisPanel({ analysis, model }: { analysis: ResearchAnalysis | null; model: string | null }) {
  if (!analysis) {
    return (
      <div className="card" style={{ padding: 18 }}>
        <h2 style={{ margin: "0 0 5px", fontSize: 15, fontWeight: 650 }}>AI product analysis</h2>
        <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
          No analysis has been generated for this product. Analysis runs automatically for candidates
          that clear the score threshold, and requires <span className="mono">ANTHROPIC_API_KEY</span> to be set.
        </p>
      </div>
    );
  }

  return (
    <div className="card" style={{ padding: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>AI product analysis</h2>
        <span className="subtle" style={{ fontSize: 11 }}>
          Model assessment of the supplier and market data above{model ? ` · ${model}` : ""}
        </span>
      </div>

      <p style={{ margin: "13px 0 0", fontSize: 13.5, lineHeight: 1.6 }}>{analysis.summary}</p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 18, marginTop: 18 }}>
        <Section title="Who would buy it">
          <p style={{ margin: 0 }}>{analysis.targetCustomer}</p>
        </Section>

        <Section title="Why it could sell">
          <p style={{ margin: 0 }}>{analysis.whyItCouldSell}</p>
        </Section>

        <Section title="Why now">
          <p style={{ margin: 0 }}>{analysis.whyNow}</p>
        </Section>

        <Section title="Positioning">
          <p style={{ margin: 0 }}>{analysis.positioning}</p>
        </Section>

        <Section title="Marketing angles">
          <List items={analysis.marketingAngles} />
        </Section>

        <Section title="Ad concepts">
          <List items={analysis.adConcepts} />
        </Section>

        <Section title="Likely objections">
          <List items={analysis.objections} />
        </Section>

        <Section title="Risks" tone="warn">
          <List items={analysis.risks} />
        </Section>
      </div>

      <div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
        <div className="eyebrow" style={{ marginBottom: 9 }}>
          Model estimates (not measurements)
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 9 }}>
          <Judgement label="Impulse buy" value={analysis.scores.impulseBuy} />
          <Judgement label="Problem solving" value={analysis.scores.problemSolving} />
          <Judgement label="Differentiation" value={analysis.scores.differentiation} />
          <Judgement label="Market size" value={analysis.scores.marketSize} />
          <Judgement label="Repeat purchase" value={analysis.scores.repeatPurchase} />
          <Judgement label="Seasonality" value={analysis.scores.seasonality} />
          <Judgement label="Acquisition difficulty" value={analysis.scores.acquisitionDifficulty} invert />
        </div>
        <p className="subtle" style={{ fontSize: 11.5, margin: "11px 0 0" }}>
          {analysis.scoreRationale}
        </p>
      </div>
    </div>
  );
}

function Section({ title, children, tone }: { title: string; children: React.ReactNode; tone?: "warn" }) {
  return (
    <div>
      <div className="eyebrow" style={{ color: tone === "warn" ? "var(--warn)" : undefined, marginBottom: 6 }}>
        {title}
      </div>
      <div style={{ fontSize: 12.8, lineHeight: 1.6 }} className="muted">
        {children}
      </div>
    </div>
  );
}

function List({ items }: { items: string[] }) {
  return (
    <ul style={{ margin: 0, paddingLeft: 17, display: "flex", flexDirection: "column", gap: 5 }}>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

function Judgement({ label, value, invert }: { label: string; value: number; invert?: boolean }) {
  // For acquisition difficulty a high number is bad, so the colour flips.
  const good = invert ? value < 45 : value >= 65;
  const bad = invert ? value >= 70 : value < 35;

  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
      <span className="subtle">{label}</span>
      <strong style={{ color: good ? "var(--good)" : bad ? "var(--bad)" : "var(--text)" }}>{Math.round(value)}</strong>
    </div>
  );
}
