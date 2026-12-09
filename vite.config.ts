import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { isMigrationFile } from "./scripts/migration-plan.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup when DATABASE_URL is unset
 * (local development fallback). Production imports use DATABASE_URL directly.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "spencers:pglite-bootstrap",
    apply: "serve",
    configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      void (async () => {
        try {
          const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
            ensureDbReady?: () => Promise<void>;
          };
          if (typeof mod.ensureDbReady === "function") {
            await mod.ensureDbReady();
          }
        } catch (err) {
          console.error("[spencers] DB bootstrap failed:", err);
        }
      })();
    },
  };
}

export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    pgliteBootstrapPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
          }),
        ]
      : []),
    viteReact(),
  ],
}));
