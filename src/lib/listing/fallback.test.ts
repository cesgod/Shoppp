import { describe, expect, it } from "vitest";
import { buildFallbackContent, cleanDescription, cleanSupplierTitle } from "./fallback";

describe("cleanSupplierTitle", () => {
  it("strips keyword-stuffing from a typical supplier title", () => {
    const title = cleanSupplierTitle(
      "2024 New Hot Sale Portable Mini USB Rechargeable Blender Juicer Cup For Home Travel Wholesale",
    );

    expect(title).not.toMatch(/2024|Hot|Sale|Wholesale/i);
    expect(title).toContain("Blender");
    expect(title).toContain("USB");
  });

  it("does not leave a dangling preposition after removals", () => {
    const title = cleanSupplierTitle("Silicone Baking Mat For Wholesale Dropshipping");
    expect(title).not.toMatch(/\b(For|With|And)$/);
  });

  it("keeps measurements intact", () => {
    expect(cleanSupplierTitle("Hot Sale Insulated Tumbler 500ml Wholesale")).toContain("500ml");
    expect(cleanSupplierTitle("New LED Strip Light 5m Kit")).toContain("5m");
  });

  it("collapses the repetition keyword-stuffing produces", () => {
    const title = cleanSupplierTitle("Phone Holder Car Phone Holder Mount Phone Holder");
    expect(title.toLowerCase().split("phone").length - 1).toBe(1);
  });

  it("keeps the original when stripping would leave too little", () => {
    // Every word is noise; over-trimming would stop naming the product.
    const title = cleanSupplierTitle("Hot Sale Wholesale");
    expect(title.length).toBeGreaterThan(0);
  });

  it("never invents a word that was not in the original", () => {
    const original = "Portable Mini Blender Cup";
    const cleaned = cleanSupplierTitle(original).toLowerCase();
    for (const word of cleaned.split(" ")) {
      expect(original.toLowerCase()).toContain(word);
    }
  });

  it("handles an empty title without throwing", () => {
    expect(cleanSupplierTitle("   ")).toBe("Untitled product");
  });
});

describe("cleanDescription", () => {
  it("reduces supplier HTML to readable prose", () => {
    const out = cleanDescription("<p>A compact blender.</p><br><div>Rechargeable&nbsp;battery.</div>");
    expect(out).toBe("A compact blender. Rechargeable battery.");
    expect(out).not.toContain("<");
  });

  it("returns an empty string for missing input", () => {
    expect(cleanDescription(null)).toBe("");
  });
});

describe("buildFallbackContent", () => {
  const input = {
    name: "2024 Hot Sale Stainless Steel Insulated Tumbler 500ml Wholesale",
    description: "<p>Keeps drinks hot or cold.</p>",
    category: "Drinkware",
    material: "Stainless steel",
    weightGrams: 380,
    variants: [
      { name: "Black", options: { Color: "Black" } },
      { name: "Steel", options: { Color: "Steel" } },
    ],
  };

  it("states only facts the supplier actually reported", () => {
    const content = buildFallbackContent(input);

    expect(content.specifications).toContainEqual({ label: "Material", value: "Stainless steel" });
    expect(content.specifications).toContainEqual({ label: "Weight", value: "380 g" });
    expect(content.specifications).toContainEqual({ label: "Color", value: "Black, Steel" });
  });

  it("omits a specification the supplier did not report", () => {
    const content = buildFallbackContent({ ...input, material: null, weightGrams: null });
    const labels = content.specifications.map((s) => s.label);

    expect(labels).not.toContain("Material");
    expect(labels).not.toContain("Weight");
  });

  it("leaves benefits and FAQ empty rather than inventing them", () => {
    // These need judgement about the product; without a model, silence is right.
    const content = buildFallbackContent(input);
    expect(content.benefits).toEqual([]);
    expect(content.faq).toEqual([]);
  });

  it("derives features from real variant data", () => {
    const content = buildFallbackContent(input);
    expect(content.features.join(" ")).toContain("Black, Steel");
  });

  it("converts kilogram-scale weights sensibly", () => {
    const content = buildFallbackContent({ ...input, weightGrams: 1450 });
    expect(content.specifications).toContainEqual({ label: "Weight", value: "1.45 kg" });
  });

  it("skips positional option labels that carry no information", () => {
    const content = buildFallbackContent({
      ...input,
      variants: [{ options: { Option: "A" } }, { options: { Option: "B" } }],
    });
    expect(content.specifications.map((s) => s.label)).not.toContain("Option");
  });

  it("respects Shopify's field limits", () => {
    const content = buildFallbackContent({ ...input, name: "Word ".repeat(200) });
    expect(content.seoTitle.length).toBeLessThanOrEqual(70);
    expect(content.seoDescription.length).toBeLessThanOrEqual(160);
    expect(content.tags.length).toBeLessThanOrEqual(12);
  });
});
