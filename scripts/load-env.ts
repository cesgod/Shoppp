import fs from "node:fs";
import path from "node:path";

/**
 * Load `.env` for standalone scripts.
 *
 * Next.js loads `.env` itself, but `tsx scripts/*.ts` does not — which made
 * `npm run doctor` report every integration as unconfigured even when the
 * credentials were present, the most misleading possible output from a
 * diagnostic tool.
 *
 * Real environment variables always win, so a value exported in the shell or
 * injected by a host is never overwritten by the file.
 */
export function loadEnv(): void {
  for (const file of [".env.local", ".env"]) {
    const full = path.resolve(process.cwd(), file);
    if (!fs.existsSync(full)) continue;

    for (const line of fs.readFileSync(full, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;

      const key = trimmed.slice(0, eq).trim();
      if (!key || key in process.env) continue;

      // Strip one layer of matching quotes, as dotenv does.
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
        (value.startsWith("'") && value.endsWith("'") && value.length > 1)
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}
