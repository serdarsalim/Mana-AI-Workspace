import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/server.ts", "src/scripts/distill.ts", "src/scripts/gardener.ts", "src/scripts/circle-harvest.ts", "src/scripts/memory-check.ts", "src/scripts/character-sleep.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  // better-sqlite3: native binding. exceljs: large CJS dep with dynamic
  // requires (zip/csv streaming). sharp: native libvips binding (webp
  // transcode). Resolve all three at runtime from node_modules, not bundled.
  external: ["better-sqlite3", "exceljs", "sharp", "fastembed", "@qdrant/js-client-rest"],
  // The cockpit finds its package (schema.sql, public/, data/) and the owner's
  // data at runtime through src/lib/paths.ts, which walks up from the module to
  // the dashboard's package.json: the same answer from src/, dist/ and dist/scripts.
});
