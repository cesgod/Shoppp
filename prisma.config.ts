import path from "node:path";
import { defineConfig } from "prisma/config";
import { resolveDatabaseUrl } from "./src/lib/database-url";

/**
 * Prisma CLI configuration.
 *
 * As of Prisma 7 the connection URL lives here for migration commands rather
 * than in schema.prisma. The runtime connection is established separately via
 * the driver adapter in src/lib/db.ts — both go through resolveDatabaseUrl so
 * a relative SQLite path cannot resolve to two different files.
 */
export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
  migrations: {
    path: path.join("prisma", "migrations"),
  },
  datasource: {
    url: resolveDatabaseUrl(process.env.DATABASE_URL),
  },
});
