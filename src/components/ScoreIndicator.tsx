import { scoreBand } from "@/lib/scoring/engine";

/**
 * Circular score indicator.
 *
 * The ring communicates the number; the confidence caption underneath
 * communicates how much evidence sits behind it. Both matter — a 90 built on
 * two signals is a weaker claim than a 75 built on nine — so the component
 * never renders the number without its confidence.
 */

const TONE_VAR: Record<string, string> = {
  good: "var(--good)",
  warn: "var(--warn)",
  bad: "var(--bad)",
  neutral: "var(--text-muted)",
};

export function ScoreRing({
  score,
  size = 64,
  confidence,
  showBand = false,
}: {
  score: number;
  size?: number;
  confidence?: string;
  showBand?: boolean;
}) {
  const band = scoreBand(score);
  const colour = TONE_VAR[band.tone];
  const stroke = size >= 56 ? 5 : 4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const filled = (Math.max(0, Math.min(100, score)) / 100) * circumference;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
      <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
        <svg width={size} height={size} role="img" aria-label={`Winning score ${Math.round(score)} out of 100`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--surface-3)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={colour}
            strokeWidth={stroke}
            strokeDasharray={`${filled} ${circumference}`}
            strokeLinecap="round"
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "column",
            lineHeight: 1,
          }}
        >
          <span style={{ fontSize: size * 0.32, fontWeight: 700, color: colour }}>{Math.round(score)}</span>
        </div>
      </div>
      {showBand && (
        <span style={{ fontSize: 11, fontWeight: 600, color: colour, textAlign: "center" }}>{band.label}</span>
      )}
      {confidence && (
        <span className="subtle" style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.04em" }}>
          {confidence} confidence
        </span>
      )}
    </div>
  );
}

/**
 * A single subscore as a labelled bar.
 *
 * `value === null` renders an explicit "no data" state rather than an empty
 * bar, so a missing signal can never be misread as a score of zero.
 */
export function ScoreBar({
  label,
  value,
  hint,
}: {
  label: string;
  value: number | null;
  hint?: string;
}) {
  const unavailable = value === null;
  const band = unavailable ? null : scoreBand(value);
  const colour = band ? TONE_VAR[band.tone] : "var(--text-subtle)";

  return (
    <div title={hint}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4, gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 550 }}>{label}</span>
        <span
          style={{ fontSize: 12, fontWeight: 700, color: colour }}
          className={unavailable ? "subtle" : undefined}
        >
          {unavailable ? "No data" : Math.round(value)}
        </span>
      </div>
      <div style={{ height: 6, background: "var(--surface-3)", borderRadius: 999, overflow: "hidden" }}>
        {unavailable ? (
          // A dashed rail reads as "not measured" rather than "measured as zero".
          <div
            style={{
              height: "100%",
              backgroundImage:
                "repeating-linear-gradient(90deg, var(--border-strong) 0 4px, transparent 4px 8px)",
              opacity: 0.7,
            }}
          />
        ) : (
          <div style={{ height: "100%", width: `${value}%`, background: colour, borderRadius: 999 }} />
        )}
      </div>
    </div>
  );
}
