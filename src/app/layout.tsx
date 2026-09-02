import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { publicConfig } from "@/lib/env";
import { countDemoProducts } from "@/lib/queries";

export const metadata: Metadata = {
  title: "Product Intelligence",
  description: "Product research and launch system for Shopify with CJdropshipping fulfilment.",
};

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/catalog", label: "Catalog" },
  { href: "/runs", label: "Research runs" },
  { href: "/settings", label: "Settings" },
];

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const config = publicConfig();
  // Keyed to rows that actually exist, so the banner cannot claim demo mode
  // while showing real data, or stay silent while showing seeded data.
  const demoCount = await countDemoProducts();
  const missing = config.integrations.filter((i) => !i.configured);

  return (
    <html lang="en">
      <body>
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
          <header
            style={{
              borderBottom: "1px solid var(--border)",
              background: "var(--surface)",
              position: "sticky",
              top: 0,
              zIndex: 20,
            }}
          >
            <div
              style={{
                maxWidth: 1400,
                margin: "0 auto",
                padding: "0 24px",
                display: "flex",
                alignItems: "center",
                gap: 28,
                height: 56,
              }}
            >
              <Link href="/" style={{ display: "flex", alignItems: "center", gap: 9, flexShrink: 0 }}>
                <div
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 6,
                    background: "var(--accent)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "var(--accent-text)",
                    fontWeight: 800,
                    fontSize: 13,
                  }}
                >
                  P
                </div>
                <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: "-0.01em" }}>
                  Product Intelligence
                </span>
              </Link>

              <nav style={{ display: "flex", gap: 4, flex: 1 }}>
                {NAV.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    style={{ padding: "6px 11px", borderRadius: 7, fontSize: 13, fontWeight: 550 }}
                    className="muted"
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>

              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {config.shopDomain && (
                  <span className="subtle mono" style={{ fontSize: 11 }}>
                    {config.shopDomain}
                  </span>
                )}
                {missing.length > 0 && (
                  <Link href="/settings" className="badge badge-warn" title={missing.map((m) => m.label).join(", ")}>
                    {missing.length} integration{missing.length > 1 ? "s" : ""} not connected
                  </Link>
                )}
              </div>
            </div>
          </header>

          {demoCount > 0 && (
            <div
              style={{
                background: "var(--warn-soft)",
                color: "var(--warn)",
                padding: "7px 24px",
                fontSize: 12,
                fontWeight: 600,
                textAlign: "center",
              }}
            >
              Showing {demoCount} demo product{demoCount === 1 ? "" : "s"} — supplier facts are invented, though the
              scores are computed by the real engine. Remove with{" "}
              <span className="mono">npm run db:seed -- --clear</span>
            </div>
          )}

          <main style={{ flex: 1, maxWidth: 1400, margin: "0 auto", padding: "26px 24px 64px", width: "100%" }}>
            {children}
          </main>

          <footer
            style={{
              borderTop: "1px solid var(--border)",
              padding: "16px 24px",
              fontSize: 11,
              textAlign: "center",
            }}
            className="subtle"
          >
            Scores and profit figures are estimates from stated assumptions, not predictions of sales.
          </footer>
        </div>
      </body>
    </html>
  );
}
