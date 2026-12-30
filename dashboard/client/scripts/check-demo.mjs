// Compile and run the public website's contract checks using the client's own aliases and dependencies: each
// extension's scripts/site-contract.test.ts (the website extension's; docs/mana-core.md, "Extensions").
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "..");
const extensions = process.env.MANA_EXTENSIONS_DIR || path.resolve(root, "../../extensions");
const tests = existsSync(extensions) ? (await readdir(extensions)).map((n) => path.join(extensions, n, "scripts", "site-contract.test.ts")).filter(existsSync) : [];
if (!tests.length) { console.log("No website contract checks (no extension has scripts/site-contract.test.ts)."); process.exit(0); }
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("vite/package.json"))("esbuild");
const out = path.join(root, "node_modules/.cache/mana-demo-check.mjs");
// Vite's "?raw" (a file's text as a string; the demo's Quran reads its Tanzil
// files this way). esbuild has no such suffix, so load those as text here.
const rawImports = {
  name: "vite-raw",
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "vite-raw" }));
    b.onLoad({ filter: /.*/, namespace: "vite-raw" }, async (a) => ({ contents: await readFile(a.path, "utf8"), loader: "text" }));
  },
};
await mkdir(path.dirname(out), { recursive: true });
for (const entry of tests) try {
  await build({ entryPoints: [entry], outfile: out,
    bundle: true, platform: "node", format: "esm", packages: "external",
    // Vite's import.meta.glob (the demo's Books bundles its EPUBs this way) has
    // no esbuild equivalent; the contract checks don't need the files, so it
    // finds none here.
    define: { "import.meta.env.VITE_DEMO": "true", "import.meta.env.DEV": "false", "import.meta.env.VITE_CHAT_API": '""', "import.meta.env.BASE_URL": JSON.stringify("/"), "import.meta.glob": "__viteGlob" },
    banner: { js: "const __viteGlob = () => ({});" },
    alias: { "@shared": path.resolve(root, "../src"), "@extensions": extensions, "@": path.join(root, "src") },
    loader: { ".webp": "dataurl", ".svg": "dataurl" }, plugins: [rawImports] });
  await import(pathToFileURL(out).href);
} finally { await rm(out, { force: true }); }
