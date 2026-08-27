import path from "node:path";
import fs from "node:fs";

/**
 * Resolve DATABASE_URL to something both the Prisma CLI and the running app
 * agree on.
 *
 * A relative `file:` URL is ambiguous: the Prisma CLI resolves it against the
 * schema's directory, while the client resolves it against the process working
 * directory. With `file:./dev.db` that silently produces two different
 * databases — migrations land in one, queries read the other, and every table
 * appears to be missing. Anchoring relative paths to the project root removes
 * the ambiguity.
 *
 * Non-SQLite URLs (PostgreSQL and friends) are returned untouched.
 */

/** Walk upward for the directory containing package.json. */
function findProjectRoot(start: string): string {
  let current = start;
  for (let depth = 0; depth < 8; depth++) {
    if (fs.existsSync(path.join(current, "package.json"))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return start;
}

export function resolveDatabaseUrl(raw?: string): string {
  const url = raw?.trim() || "file:./prisma/dev.db";

  if (!url.startsWith("file:")) return url;

  const filePath = url.slice("file:".length);
  // `file::memory:` and absolute paths are already unambiguous.
  if (filePath.startsWith(":") || path.isAbsolute(filePath)) return url;

  const root = findProjectRoot(process.cwd());
  return `file:${path.resolve(root, filePath)}`;
}
