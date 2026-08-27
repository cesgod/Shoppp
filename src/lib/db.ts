import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { resolveDatabaseUrl } from "./database-url";

/**
 * Prisma singleton.
 *
 * Prisma 7 connects through a driver adapter rather than a URL in the schema.
 * To deploy on PostgreSQL: swap this for `@prisma/adapter-pg`, change the
 * provider in prisma/schema.prisma, and point DATABASE_URL at the server. No
 * model definitions need to change.
 *
 * The client is stashed on globalThis because Next.js re-evaluates modules on
 * hot reload, which would otherwise open a new connection pool per edit.
 */

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient(): PrismaClient {
  // Resolved to an absolute path so the app and the Prisma CLI open the same
  // file — see resolveDatabaseUrl.
  const url = resolveDatabaseUrl(process.env.DATABASE_URL);
  const adapter = new PrismaBetterSqlite3({ url });

  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/** Parse a JSON TEXT column, returning a fallback rather than throwing. */
export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}
