import { NextResponse } from "next/server";
import { AppError } from "./errors";
import { createLogger, describeError } from "./logger";
import { env } from "./env";

const log = createLogger("api");

/**
 * Shared route helpers.
 *
 * `handle` is the single error boundary for every API route: it converts the
 * error taxonomy into status codes and, crucially, ensures an unexpected
 * exception never leaks a stack trace or a credential to the client.
 */

export async function handle<T>(operation: string, fn: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await fn());
  } catch (err) {
    if (err instanceof AppError) {
      // Expected conditions — including "not configured" — are logged at warn
      // level and returned with their own status.
      log.warn("request failed", { operation, code: err.code, message: err.message });
      return NextResponse.json(err.toJSON(), { status: err.status });
    }

    const described = describeError(err);
    log.error("unhandled route error", { operation, ...described });
    return NextResponse.json(
      { error: { code: "internal_error", message: "Something went wrong handling this request." } },
      { status: 500 },
    );
  }
}

/**
 * Guard for scheduled endpoints.
 *
 * Requires JOB_SECRET as a bearer token. When the secret is unset the endpoint
 * refuses outright rather than defaulting to open — an unauthenticated job
 * endpoint would let anyone spend the account's API budget.
 */
export function assertJobAuth(request: Request): void {
  const secret = env().JOB_SECRET;
  if (!secret) {
    throw new AppError(
      "job_auth_unconfigured",
      "JOB_SECRET is not set, so scheduled job endpoints are disabled.",
      503,
    );
  }

  const header = request.headers.get("authorization") ?? "";
  const provided = header.replace(/^Bearer\s+/i, "").trim();

  if (provided !== secret) {
    throw new AppError("unauthorized", "Invalid job credentials.", 401);
  }
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
}
