import Link from "next/link";
import { getCatalog } from "@/lib/queries";
import { PRODUCT_STATUSES } from "@/lib/enums";
import { ScoreRing } from "@/components/ScoreIndicator";
import { StatusBadge, StockBadge, TrendDelta } from "@/components/StatusBadge";

export const dynamic = "force-dynamic";

/**
 * Full catalog with filters.
 *
 * Filters are URL state so a particular view — say, everything above 70 with a
 * 30% margin that is still in stock — can be bookmarked and shared.
 */
export default async function CatalogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const one = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };

  const filters = {
    search: one("q") || undefined,
    status: one("status") || undefined,
    minScore: one("minScore") ? Number(one("minScore")) : undefined,
    maxCost: one("maxCost") ? Number(one("maxCost")) : undefined,
    minMargin: one("minMargin") ? Number(one("minMargin")) : undefined,
    inStockOnly: one("inStock") === "1",
    sort: (one("sort") as "score" | "margin" | "profit" | "recent" | "cost" | undefined) ?? "score",
    page: one("page") ? Number(one("page")) : 1,
  };

  const { products, total, page, pageSize } = await getCatalog(filters);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-0.02em" }}>Catalog</h1>
        <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
          {total} product{total === 1 ? "" : "s"} analyzed.
        </p>
      </div>

      <form className="card" style={{ padding: 14 }} method="get">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 11 }}>
          <div style={{ gridColumn: "span 2", minWidth: 160 }}>
            <label className="label" htmlFor="q">Search</label>
            <input id="q" name="q" className="input" defaultValue={filters.search ?? ""} placeholder="Title or category" />
          </div>
          <div>
            <label className="label" htmlFor="status">Status</label>
            <select id="status" name="status" className="select" defaultValue={filters.status ?? ""}>
              <option value="">Any</option>
              {PRODUCT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, " ").toLowerCase()}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="minScore">Min score</label>
            <input id="minScore" name="minScore" type="number" min={0} max={100} className="input" defaultValue={filters.minScore ?? ""} />
          </div>
          <div>
            <label className="label" htmlFor="maxCost">Max CJ cost</label>
            <input id="maxCost" name="maxCost" type="number" min={0} step={0.5} className="input" defaultValue={filters.maxCost ?? ""} />
          </div>
          <div>
            <label className="label" htmlFor="minMargin">Min margin %</label>
            <input id="minMargin" name="minMargin" type="number" min={0} max={100} className="input" defaultValue={filters.minMargin ?? ""} />
          </div>
          <div>
            <label className="label" htmlFor="sort">Sort by</label>
            <select id="sort" name="sort" className="select" defaultValue={filters.sort}>
              <option value="score">Score</option>
              <option value="margin">Margin</option>
              <option value="profit">Profit</option>
              <option value="cost">Lowest cost</option>
              <option value="recent">Recently updated</option>
            </select>
          </div>
        </div>

        <div style={{ display: "flex", gap: 14, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12.5 }}>
            <input type="checkbox" name="inStock" value="1" defaultChecked={filters.inStockOnly} />
            In stock only
          </label>
          <button type="submit" className="btn btn-primary btn-sm">Apply filters</button>
          <Link href="/catalog" className="btn btn-sm">Reset</Link>
        </div>
      </form>

      {products.length === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: "center" }} >
          <span className="muted">No products match these filters.</span>
        </div>
      ) : (
        <div className="card scroll-x">
          <table className="data">
            <thead>
              <tr>
                <th style={{ width: 58 }}>Score</th>
                <th>Product</th>
                <th>Status</th>
                <th>Stock</th>
                <th>CJ cost</th>
                <th>Sell at</th>
                <th>Profit</th>
                <th>Margin</th>
                <th>Δ</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <tr key={product.id}>
                  <td>
                    <ScoreRing score={product.latestScore ?? 0} size={38} />
                  </td>
                  <td style={{ maxWidth: 320 }}>
                    <Link href={`/products/${product.id}`} style={{ fontWeight: 600 }}>
                      {product.title.length > 70 ? `${product.title.slice(0, 70)}…` : product.title}
                    </Link>
                    <div className="subtle" style={{ fontSize: 11 }}>
                      {product.category ?? "Uncategorised"}
                    </div>
                  </td>
                  <td><StatusBadge status={product.status} /></td>
                  <td><StockBadge outOfStock={product.outOfStock} quantity={product.totalInventory} /></td>
                  <td>{product.unitCost !== null ? `$${product.unitCost.toFixed(2)}` : "—"}</td>
                  <td>{product.recommendedPrice !== null ? `$${product.recommendedPrice.toFixed(2)}` : "—"}</td>
                  <td style={{ color: (product.estimatedProfit ?? 0) > 0 ? "var(--good)" : undefined, fontWeight: 600 }}>
                    {product.estimatedProfit !== null ? `$${product.estimatedProfit.toFixed(2)}` : "—"}
                  </td>
                  <td>{product.estimatedMargin !== null ? `${product.estimatedMargin.toFixed(0)}%` : "—"}</td>
                  <td><TrendDelta delta={product.scoreDelta} /></td>
                  <td>
                    <Link href={`/products/${product.id}`} className="btn btn-sm">Open</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div style={{ display: "flex", gap: 8, justifyContent: "center", alignItems: "center" }}>
          {page > 1 && (
            <Link href={`/catalog?${buildQuery(params, page - 1)}`} className="btn btn-sm">Previous</Link>
          )}
          <span className="subtle" style={{ fontSize: 12 }}>
            Page {page} of {pages}
          </span>
          {page < pages && (
            <Link href={`/catalog?${buildQuery(params, page + 1)}`} className="btn btn-sm">Next</Link>
          )}
        </div>
      )}
    </div>
  );
}

function buildQuery(params: Record<string, string | string[] | undefined>, page: number): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "page") continue;
    const single = Array.isArray(value) ? value[0] : value;
    if (single) query.set(key, single);
  }
  query.set("page", String(page));
  return query.toString();
}
