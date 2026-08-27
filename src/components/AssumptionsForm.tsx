"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { EconomicsAssumptions } from "@/lib/economics/calculator";

/**
 * Editable economics assumptions.
 *
 * Every figure the profit calculator uses is exposed here — none are hidden in
 * code — because a margin estimate is only meaningful if the operator can see
 * and change what produced it.
 */

const FIELDS: Array<{
  key: keyof EconomicsAssumptions;
  label: string;
  help: string;
  type: "number" | "text";
  step?: number;
  min?: number;
  max?: number;
}> = [
  { key: "targetMarkup", label: "Target markup", help: "Retail multiple applied to landed cost.", type: "number", step: 0.1, min: 1, max: 20 },
  { key: "paymentFeePercent", label: "Payment fee %", help: "Processor percentage per order.", type: "number", step: 0.1, min: 0, max: 20 },
  { key: "paymentFeeFixed", label: "Payment fee fixed", help: "Flat processor fee per order, in USD.", type: "number", step: 0.01, min: 0, max: 10 },
  { key: "platformFeePercent", label: "Platform fee %", help: "Shopify transaction fee, where your plan applies one.", type: "number", step: 0.1, min: 0, max: 20 },
  { key: "adCostPercent", label: "Advertising allowance %", help: "Planning figure for acquisition cost as a share of price. Not a measured CPA.", type: "number", step: 1, min: 0, max: 90 },
  { key: "refundAllowancePercent", label: "Refund allowance %", help: "Expected refunds and chargebacks as a share of price.", type: "number", step: 0.5, min: 0, max: 30 },
  { key: "minAcceptableMargin", label: "Minimum acceptable margin %", help: "Products below this are capped in the score.", type: "number", step: 1, min: 0, max: 80 },
  { key: "destinationCountry", label: "Destination country", help: "ISO code used for CJ freight quotes, e.g. US.", type: "text" },
  { key: "displayCurrency", label: "Display currency", help: "For display only; costs are computed in USD.", type: "text" },
];

export function AssumptionsForm({ initial }: { initial: EconomicsAssumptions }) {
  const router = useRouter();
  const [values, setValues] = useState<EconomicsAssumptions>(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const payload = await response.json();

      if (!response.ok) {
        setMessage({ ok: false, text: payload?.error?.message ?? "Could not save." });
        return;
      }
      setMessage({
        ok: true,
        text: "Saved. Profit figures recompute against these assumptions immediately; scores update on the next research run.",
      });
      router.refresh();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ padding: 18 }}>
      <h2 style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 650 }}>Economics assumptions</h2>
      <p className="muted" style={{ margin: "0 0 15px", fontSize: 12.5 }}>
        These drive every profit figure and the margin component of the score.
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 13 }}>
        {FIELDS.map((field) => (
          <div key={String(field.key)}>
            <label className="label" htmlFor={String(field.key)}>
              {field.label}
            </label>
            <input
              id={String(field.key)}
              className="input"
              type={field.type}
              step={field.step}
              min={field.min}
              max={field.max}
              value={String(values[field.key])}
              onChange={(e) =>
                setValues((current) => ({
                  ...current,
                  [field.key]: field.type === "number" ? Number(e.target.value) : e.target.value,
                }))
              }
            />
            <div className="subtle" style={{ fontSize: 10.5, marginTop: 3 }}>
              {field.help}
            </div>
          </div>
        ))}
      </div>

      {message && (
        <div
          style={{
            marginTop: 13,
            fontSize: 12.2,
            fontWeight: 550,
            color: message.ok ? "var(--good)" : "var(--bad)",
          }}
        >
          {message.text}
        </div>
      )}

      <button type="button" className="btn btn-primary" onClick={save} disabled={saving} style={{ marginTop: 14 }}>
        {saving ? "Saving…" : "Save assumptions"}
      </button>
    </div>
  );
}
