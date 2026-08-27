"use client";

import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

/**
 * Market-analysis charts.
 *
 * Each chart renders an empty state naming what is missing rather than an
 * empty axis, so a blank panel always explains itself. Components with no data
 * are dropped from the radar entirely — plotting them at zero would misreport
 * "not measured" as "measured badly".
 */

const AXIS = { fontSize: 11, fill: "var(--text-subtle)" };

export function ProductCharts({
  scoreHistory,
  trendPoints,
  components,
}: {
  scoreHistory: Array<{ date: string; total: number; margin: number | null; demand: number | null; competition: number | null }>;
  trendPoints: Array<{ date: string; value: number }>;
  components: Array<{ component: string; value: number | null }>;
}) {
  const radarData = components.filter((c) => c.value !== null) as Array<{ component: string; value: number }>;
  const excluded = components.filter((c) => c.value === null).map((c) => c.component);

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(330px, 1fr))", gap: 16 }}>
      <ChartCard
        title="Search interest over time"
        subtitle="Normalised 0-100 index from the configured trends provider."
        empty={trendPoints.length === 0 ? "No trend provider is connected, so there is no interest history to plot." : null}
      >
        <ResponsiveContainer width="100%" height={210}>
          <AreaChart data={trendPoints} margin={{ top: 6, right: 6, left: -22, bottom: 0 }}>
            <defs>
              <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.34} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={40} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} domain={[0, 100]} />
            <Tooltip content={<ChartTooltip />} />
            <Area type="monotone" dataKey="value" stroke="var(--accent)" strokeWidth={2} fill="url(#trendFill)" name="Interest" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Opportunity profile"
        subtitle={
          excluded.length > 0
            ? `Excluded for want of data: ${excluded.join(", ")}.`
            : "Every component is backed by real data."
        }
        empty={radarData.length < 3 ? "Not enough scored components to plot a profile yet." : null}
      >
        <ResponsiveContainer width="100%" height={210}>
          <RadarChart data={radarData} outerRadius="72%">
            <PolarGrid stroke="var(--border)" />
            <PolarAngleAxis dataKey="component" tick={{ fontSize: 10, fill: "var(--text-subtle)" }} />
            <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
            <Tooltip content={<ChartTooltip />} />
            <Radar
              dataKey="value"
              stroke="var(--accent)"
              fill="var(--accent)"
              fillOpacity={0.26}
              name="Score"
            />
          </RadarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Score history"
        subtitle="How this product's score has moved across research runs."
        empty={scoreHistory.length < 2 ? "Only one score recorded so far — history appears after the next run." : null}
      >
        <ResponsiveContainer width="100%" height={210}>
          <LineChart data={scoreHistory} margin={{ top: 6, right: 6, left: -22, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={30} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} domain={[0, 100]} />
            <Tooltip content={<ChartTooltip />} />
            <Line type="monotone" dataKey="total" stroke="var(--accent)" strokeWidth={2.2} dot={false} name="Overall" />
            <Line type="monotone" dataKey="margin" stroke="var(--good)" strokeWidth={1.5} dot={false} name="Margin" connectNulls />
            <Line type="monotone" dataKey="demand" stroke="var(--warn)" strokeWidth={1.5} dot={false} name="Demand" connectNulls />
            <Line
              type="monotone"
              dataKey="competition"
              stroke="var(--info)"
              strokeWidth={1.5}
              dot={false}
              name="Competition"
              connectNulls
            />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}

function ChartCard({
  title,
  subtitle,
  empty,
  children,
}: {
  title: string;
  subtitle: string;
  empty: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="card" style={{ padding: 18 }}>
      <h3 style={{ margin: "0 0 2px", fontSize: 14, fontWeight: 650 }}>{title}</h3>
      <p className="subtle" style={{ margin: "0 0 13px", fontSize: 11.5 }}>
        {subtitle}
      </p>
      {empty ? (
        <div
          style={{
            height: 210,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            padding: 20,
          }}
          className="subtle"
        >
          <span style={{ fontSize: 12.5, maxWidth: 280 }}>{empty}</span>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number | string; color?: string }>;
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;

  return (
    <div
      className="card"
      style={{ padding: "7px 10px", fontSize: 12, boxShadow: "var(--shadow-md)" }}
    >
      {label !== undefined && (
        <div className="subtle" style={{ fontSize: 11, marginBottom: 3 }}>
          {label}
        </div>
      )}
      {payload.map((entry, index) => (
        <div key={index} style={{ display: "flex", gap: 8, justifyContent: "space-between" }}>
          <span style={{ color: entry.color }}>{entry.name}</span>
          <strong>{typeof entry.value === "number" ? entry.value.toFixed(1) : entry.value}</strong>
        </div>
      ))}
    </div>
  );
}
