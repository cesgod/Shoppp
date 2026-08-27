import { env } from "./env";

/**
 * Structured logging with credential redaction.
 *
 * Provider clients log request metadata on every call, so redaction is applied
 * centrally here rather than trusted to each call site.
 */

type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY_PATTERN = /(token|key|password|secret|authorization|apikey|access[-_]?token)/i;

/** Replace secret-looking values anywhere in a payload before it is written. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    // Redact well-known credential shapes even when they appear in a plain string.
    return value
      // Shopify Admin API access token, app secret, and custom-app token.
      .replace(/shp(at|ss|ca)_[A-Za-z0-9]+/g, (m) => `${m.slice(0, 6)}[redacted]`)
      .replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-[redacted]")
      // CJ composite API key: "CJ1234567@api@<32 hex>".
      .replace(/\b[A-Za-z0-9]+@api@[A-Za-z0-9]{16,}/g, "[redacted-cj-key]");
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_PATTERN.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

function emit(level: Level, scope: string, message: string, data?: Record<string, unknown>) {
  let threshold: Level = "info";
  try {
    threshold = env().LOG_LEVEL;
  } catch {
    // Environment not parseable yet; fall back to the default threshold rather
    // than throwing from inside the logger.
  }
  if (ORDER[level] < ORDER[threshold]) return;

  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(data ? { data: redact(data) } : {}),
  };

  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export interface Logger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
  child(childScope: string): Logger;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (m, d) => emit("debug", scope, m, d),
    info: (m, d) => emit("info", scope, m, d),
    warn: (m, d) => emit("warn", scope, m, d),
    error: (m, d) => emit("error", scope, m, d),
    child: (childScope) => createLogger(`${scope}:${childScope}`),
  };
}

export const logger = createLogger("app");

/** Normalise an unknown throwable into something safe to log or return. */
export function describeError(err: unknown): { message: string; name?: string; stack?: string } {
  if (err instanceof Error) {
    return { message: redact(err.message) as string, name: err.name, stack: err.stack };
  }
  return { message: redact(String(err)) as string };
}
