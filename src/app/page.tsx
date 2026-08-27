import Link from "next/link";
import { getDashboardShelves, getOverviewStats } from "@/lib/queries";
import { integrationStatuses } from "@/lib/env";
import { DiscoveryLauncher } from "@/components/DiscoveryLauncher";
import { ProductShelf } from "@/components/ProductShelf";

export const dynamic = "force-dynamic";

/**
 * Overview.
 *
 * The page answers three questions in order: is the system connected, what
 * needs attention, and what are the best opportunities right now. The primary
 * action — running discovery — sits above everything else because it is what
 * makes the rest of the page non-empty.
 */
export default async function OverviewPage() {
  const [stats, shelves] = await Promise.all([getOverviewStats(), getDashboardShelves()]);
  const integrations = integrationStatuses();
  const cjReady = integrations.find((i) => i.id === "cj")?.configured ?? false;
  const blocking = integrations.filter((i) => !i.configured);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 26 }}>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 20, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>
            Winning products
          </h1>
          <p className="muted" style={{ margin: "5px 0 0", fontSize: 13 }}>
            Find winning products → Analyze → Add to Shopify → Connect CJ
          </p>
        </div>
        <DiscoveryLauncher disabled={!cjReady} />
      </div>

      {blocking.length > 0 && <SetupNotice integrations={blocking} />}

      <StatRow stats={stats} />

      {stats.alerts > 0 && (
        <Link
          href="/catalog?alerts=1"
          className="card"
          style={{
            padding: "12px 16px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            borderColor: "var(--bad)",
            background: "var(--bad-soft)",
          }}
        >
          <span style={{ fontWeight: 700, color: "var(--bad)" }}>
            {stats.alerts} product{stats.alerts > 1 ? "s need" : " needs"} attention
          </span>
          <span className="muted" style={{ fontSize: 12 }}>
            Supplier stock or fulfilment mapping problems detected during the last sync.
          </span>
        </Link>
      )}

      {shelves.length === 0 ? (
        <EmptyState cjReady={cjReady} />
      ) : (
        shelves.map((shelf) => <ProductShelf key={shelf.id} shelf={shelf} />)
      )}
    </div>
  );
}

function StatRow({ stats }: { stats: Awaited<ReturnType<typeof getOverviewStats>> }) {
  const items = [
    { label: "Products analyzed", value: stats.total },
    { label: "Promising", value: stats.promising, tone: "good" as const },
    { label: "Live in store", value: stats.live },
    { label: "Out of stock", value: stats.outOfStock, tone: stats.outOfStock > 0 ? ("bad" as const) : undefined },
    {
      label: "Average score",
      value: stats.averageScore !== null ? stats.averageScore.toFixed(1) : "—",
    },
  ];

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        gap: 12,
      }}
    >
      {items.map((item) => (
        <div key={item.label} className="card" style={{ padding: "14px 16px" }}>
          <div className="eyebrow">{item.label}</div>
          <div
            style={{
              fontSize: 24,
              fontWeight: 700,
              marginTop: 4,
              color:
                item.tone === "good" ? "var(--good)" : item.tone === "bad" ? "var(--bad)" : "var(--text)",
            }}
          >
            {item.value}
          </div>
        </div>
      ))}
      <div className="card" style={{ padding: "14px 16px" }}>
        <div className="eyebrow">Last research run</div>
        {stats.lastRun ? (
          <div style={{ marginTop: 4 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {stats.lastRun.scored} scored · {stats.lastRun.discovered} new
            </div>
            <div className="subtle" style={{ fontSize: 11, marginTop: 2 }}>
              {stats.lastRun.cjApiCalls} API calls · {stats.lastRun.cacheHits} cached
            </div>
          </div>
        ) : (
          <div className="subtle" style={{ fontSize: 13, marginTop: 6 }}>
            Not run yet
          </div>
        )}
      </div>
    </div>
  );
}

function SetupNotice({ integrations }: { integrations: ReturnType<typeof integrationStatuses> }) {
  return (
    <div className="card" style={{ padding: 16, borderColor: "var(--warn)", background: "var(--warn-soft)" }}>
      <div style={{ fontWeight: 700, color: "var(--warn)", marginBottom: 8 }}>
        {integrations.length} integration{integrations.length > 1 ? "s are" : " is"} not connected
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        {integrations.map((integration) => (
          <div key={integration.id} style={{ fontSize: 12.5 }}>
            <strong>{integration.label}</strong>
            <span className="muted"> — {integration.impact}</span>
            <div className="subtle mono" style={{ fontSize: 11, marginTop: 1 }}>
              Set {integration.requires.join(", ")}
            </div>
          </div>
        ))}
      </div>
      <Link href="/settings" className="btn btn-sm" style={{ marginTop: 12 }}>
        Open setup
      </Link>
    </div>
  );
}

function EmptyState({ cjReady }: { cjReady: boolean }) {
  return (
    <div className="card" style={{ padding: 44, textAlign: "center" }}>
      <h2 style={{ margin: 0, fontSize: 17, fontWeight: 650 }}>No products analyzed yet</h2>
      <p className="muted" style={{ margin: "8px auto 0", maxWidth: 470, fontSize: 13 }}>
        {cjReady
          ? "Run a discovery search to pull candidates from CJdropshipping, score them against demand, economics, fulfilment and competition, and populate this dashboard."
          : "Connect your CJdropshipping API credentials to start discovering products. Nothing is shown here until real supplier data has been fetched — the dashboard never displays sample products."}
      </p>
    </div>
  );
}
