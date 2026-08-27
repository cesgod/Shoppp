import { describe, expect, it } from "vitest";
import { redact } from "./logger";

/**
 * Provider clients log request metadata on every call, so redaction is the
 * last line of defence against a credential reaching a log aggregator.
 */
describe("redact", () => {
  it("masks secret-looking keys regardless of their value", () => {
    const out = redact({ apiKey: "abc", accessToken: "xyz", password: "p", Authorization: "Bearer t" });
    expect(JSON.stringify(out)).not.toMatch(/abc|xyz|Bearer t/);
  });

  it("masks credential shapes embedded in free text", () => {
    const text = redact("failed with token shpat_EXAMPLETOKEN00 and shpss_EXAMPLESECRET00") as string;
    expect(text).not.toContain("abc123def456");
    expect(text).not.toContain("2169705cfe00eba8");
    // The prefix survives so the log still says which credential failed.
    expect(text).toContain("shpat_");
    expect(text).toContain("shpss_");
  });

  it("masks a CJ composite API key", () => {
    const text = redact("auth failed for CJ0000000@api@00112233445566778899aabbccddeeff") as string;
    expect(text).not.toContain("00112233445566778899aabbccddeeff");
    expect(text).toContain("[redacted-cj-key]");
  });

  it("masks an Anthropic key", () => {
    const text = redact("key sk-ant-api03-secretvalue here") as string;
    expect(text).not.toContain("secretvalue");
  });

  it("leaves ordinary values readable", () => {
    expect(redact({ productId: "abc123", count: 42 })).toEqual({ productId: "abc123", count: 42 });
  });

  it("survives nested structures without throwing", () => {
    const out = redact({ a: { b: { c: { token: "secret", list: [{ apiKey: "k" }] } } } });
    expect(JSON.stringify(out)).not.toContain("secret");
  });
});
