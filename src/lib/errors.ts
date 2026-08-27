/**
 * Error taxonomy shared by every provider client.
 *
 * The distinction that matters most is `IntegrationNotConfiguredError` versus
 * everything else: an unconfigured integration is an expected, reportable state
 * that the UI renders as "not connected", while the others are genuine
 * failures. Neither is ever silently replaced with fabricated data.
 */

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status = 500, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = details;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}

/** A required credential is absent. Expected state, not a bug. */
export class IntegrationNotConfiguredError extends AppError {
  constructor(integration: string, requires: string[]) {
    super(
      "integration_not_configured",
      `${integration} is not configured. Set ${requires.join(" and ")} to enable it.`,
      503,
      { integration, requires },
    );
  }
}

/** The provider answered, but reported a failure. */
export class ProviderError extends AppError {
  constructor(provider: string, message: string, details?: Record<string, unknown>) {
    super("provider_error", `${provider}: ${message}`, 502, { provider, ...details });
  }
}

/** The provider rejected us for rate limiting. Carries retry guidance. */
export class RateLimitError extends AppError {
  readonly retryAfterMs?: number;

  constructor(provider: string, retryAfterMs?: number) {
    super("rate_limited", `${provider} rate limit reached.`, 429, { provider, retryAfterMs });
    this.retryAfterMs = retryAfterMs;
  }
}

/** Credentials were present but rejected. */
export class AuthError extends AppError {
  constructor(provider: string, message = "authentication failed") {
    super("auth_error", `${provider}: ${message}`, 401, { provider });
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("validation_error", message, 400, details);
  }
}

export class NotFoundError extends AppError {
  constructor(what: string) {
    super("not_found", `${what} not found.`, 404);
  }
}

/** A pipeline step could not run because a precondition was unmet. */
export class PipelineError extends AppError {
  constructor(step: string, message: string, details?: Record<string, unknown>) {
    super("pipeline_error", `${step}: ${message}`, 409, { step, ...details });
  }
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof RateLimitError) return true;
  if (err instanceof IntegrationNotConfiguredError) return false;
  if (err instanceof AuthError) return false;
  if (err instanceof ValidationError) return false;
  if (err instanceof ProviderError) {
    const status = err.details?.httpStatus;
    // Retry transient upstream failures only.
    return typeof status === "number" ? status >= 500 || status === 408 : true;
  }
  // Network-level failures (DNS, socket resets) are worth another attempt.
  return err instanceof Error && /econnreset|etimedout|enotfound|socket|network|fetch failed/i.test(err.message);
}
