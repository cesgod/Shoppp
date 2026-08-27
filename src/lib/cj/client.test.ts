import { describe, expect, it } from "vitest";
import { apiKeyCandidates, numericIdFromGid } from "./client";

describe("apiKeyCandidates", () => {
  it("returns a bare key unchanged, with no speculative alternatives", () => {
    const forms = apiKeyCandidates("00112233445566778899aabbccddeeff");
    expect(forms).toEqual(["00112233445566778899aabbccddeeff"]);
  });

  it("tries the composite token as supplied before the extracted key", () => {
    // The shape CJ's "API Key & MCP Token" field produces.
    const forms = apiKeyCandidates("CJ0000000@api@00112233445566778899aabbccddeeff");

    expect(forms[0]).toBe("CJ0000000@api@00112233445566778899aabbccddeeff");
    expect(forms[1]).toBe("00112233445566778899aabbccddeeff");
    expect(forms).toHaveLength(2);
  });

  it("trims surrounding whitespace from a pasted credential", () => {
    expect(apiKeyCandidates("  abc123  ")[0]).toBe("abc123");
  });

  it("does not split a value that merely contains one @", () => {
    // An email-like key must not be mistaken for a composite token.
    const forms = apiKeyCandidates("someone@example.com");
    expect(forms).toEqual(["someone@example.com"]);
  });
});

describe("numericIdFromGid", () => {
  it("extracts the numeric id CJ expects from a Shopify GID", () => {
    expect(numericIdFromGid("gid://shopify/Product/8936460615732")).toBe("8936460615732");
    expect(numericIdFromGid("gid://shopify/ProductVariant/48243220578356")).toBe("48243220578356");
  });

  it("passes through a value that is already numeric", () => {
    expect(numericIdFromGid("12345")).toBe("12345");
  });
});
