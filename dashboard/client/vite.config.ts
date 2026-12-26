import { defineConfig, type PluginOption, searchForWorkspaceRoot } from "vite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { brotliCompressSync, gzipSync, constants as zlib } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";

// Two build targets, selected by --mode:
//
//   (default) → the real cockpit. Emitted under base /dist/ into
//   dashboard/public/dist/, served by the Node server at /dist/*.
//
//   demo → the public, server-less demo (VITE_DEMO=true via .env.demo).
//   Served from the site root on Vercel, so base is / and the bundle
//   goes to dashboard/public/dist-demo/. MSW (started in main.ts under
//   the flag) intercepts every /api/* call against localStorage, so the
//   exact same components run with no server and no real data.
// The owner's extensions (src/lib/screens.ts; docs/mana-core.md, "Extensions").
const EXTENSIONS_DIR = process.env.MANA_EXTENSIONS_DIR || fileURLToPath(new URL("../../extensions", import.meta.url));

export default defineConfig(async ({ mode }) => {
  const demo = mode === "demo";
  // The website's own build pieces (its head tags, robots.txt and other root files): each extension's
  // vite.mjs, whose default export returns Vite plugins for the demo build (docs/mana-core.md, "Extensions").
  const sitePlugins: PluginOption[] = [];
  if (demo) for (const name of await fs.readdir(EXTENSIONS_DIR).catch(() => [] as string[])) {
    const file = path.join(EXTENSIONS_DIR, name, "vite.mjs");
    if (await fs.stat(file).then(() => true, () => false)) sitePlugins.push(...(await import(pathToFileURL(file).href)).default({ mode }));
  }
  const apiTarget = process.env.MANA_API_TARGET || "http://localhost:7317";
  // Lets the publish script redirect the demo build straight into the
  // Vercel-connected repo without editing this file.
  const demoOutDir = process.env.DEMO_OUT_DIR
    ? fileURLToPath(new URL(process.env.DEMO_OUT_DIR, `file://${process.cwd()}/`))
    : fileURLToPath(new URL("../public/dist-demo", import.meta.url));

  // index.html hardcodes asset paths for the cockpit server layout
  // (/dist/favicon.png) and PWA links (/manifest.json, /icons/*) that only
  // the Node server provides. In the static demo the favicon sits at the root
  // and there's no PWA, so rewrite the favicon and drop the dead links —
  // without editing the shared index.html.
  const demoHtmlFixup: PluginOption = {
    name: "demo-index-html-fixup",
    transformIndexHtml(html: string) {
      return html
        .replace(/href="\/dist\/favicon\.png(?=[?"])/, 'href="/favicon.png')
        .replace(/\s*<!--[^>]*manifest[^>]*-->\n/, "\n")
        .replace(/\s*<link rel="manifest"[^>]*>\n/, "\n")
        .replace(/\s*<link rel="apple-touch-icon"[^>]*>\n/, "\n");
    },
  };

  // The office's room loads its CC0 models from /office/ (dashboard/public/office/, served by the
  // Node server in the cockpit). The static demo has no server, so its build carries a copy of the
  // models. CREDITS.md stays behind: the deploy checker rejects .md files, and CC0 asks no credit.
  const demoOfficeModels: PluginOption = {
    name: "demo-office-models",
    apply: "build",
    async writeBundle(options) {
      const office = fileURLToPath(new URL("../public/office", import.meta.url));
      if (!existsSync(office)) return; // Core alone has no office
      await fs.cp(office, path.join(options.dir!, "office"),
        { recursive: true, filter: (src) => !/\.(md|br|gz)$/.test(src) });
    },
  };

  // Each extension's public/ folder joins Core's public files: served by the dev server and copied into
  // the build, where a file of the same name replaces Core's (the owner's privacy page, an extension's
  // app art in tool-icons/). Looked up each time, so a new app's icon shows without restarting the dev server.
  const extensionPublic = async (): Promise<string[]> => (await fs.readdir(EXTENSIONS_DIR).catch(() => [] as string[]))
    .map((name) => path.join(EXTENSIONS_DIR, name, "public"))
    .filter((dir) => existsSync(dir));
  const publicTypes: Record<string, string> = { ".webp": "image/webp", ".svg": "image/svg+xml", ".png": "image/png", ".html": "text/html; charset=utf-8" };
  const extensionFiles: PluginOption = {
    name: "extension-public-files",
    async writeBundle(options) {
      for (const dir of await extensionPublic()) await fs.cp(dir, options.dir!, { recursive: true });
    },
    configureServer(server) {
      const base = demo ? "/" : "/dist/";
      server.middlewares.use(async (req, res, next) => {
        const url = decodeURIComponent((req.url ?? "").split("?")[0] ?? "");
        if (!url.startsWith(base)) return next();
        for (const dir of await extensionPublic()) {
          const file = path.join(dir, path.normalize(url.slice(base.length)));
          if (!file.startsWith(dir + path.sep)) continue;
          try {
            const body = await fs.readFile(file);
            res.setHeader("Content-Type", publicTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream");
            return res.end(body);
          } catch { /* not this extension's */ }
        }
        next();
      });
    },
  };

  // The cockpit is used over a ~250ms, ~170KB/s link, so the build does the
  // expensive compression once: every text asset gets .br (q11) and .gz
  // siblings that the Node server streams as-is. Source maps are skipped (big,
  // only fetched with devtools open; the server compresses them on demand).
  const precompress: PluginOption = {
    name: "cockpit-precompress",
    apply: "build",
    async writeBundle(options, bundle) {
      const dir = options.dir!;
      await Promise.all(Object.keys(bundle)
        .filter((f) => /\.(js|mjs|css|html|svg|json)$/.test(f))
        .map(async (f) => {
          const abs = path.join(dir, f);
          const buf = await fs.readFile(abs);
          if (buf.length < 1024) return;
          // Publish complete siblings atomically: the running server may read
          // these while a client build is deploying. Never expose a partial file.
          await fs.writeFile(`${abs}.br.tmp`, brotliCompressSync(buf, {
            params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: buf.length },
          }));
          await fs.rename(`${abs}.br.tmp`, `${abs}.br`);
          await fs.writeFile(`${abs}.gz.tmp`, gzipSync(buf, { level: 9 }));
          await fs.rename(`${abs}.gz.tmp`, `${abs}.gz`);
        }));
    },
  };

  // main.ts loads mana-app with a dynamic import (the demo has to start MSW
  // first), so the browser would only discover the main chunk after the entry
  // script downloads and runs: one extra round trip on every cold load.
  // modulepreload links let it fetch the chunk and its static deps in
  // parallel with the entry.
  const preloadApp: PluginOption = {
    name: "cockpit-preload-app",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;
        const app = Object.values(bundle).find((c) => c.type === "chunk" && c.name === "mana-app");
        if (!app || app.type !== "chunk") return html;
        const files = new Set<string>();
        const walk = (f: string) => {
          const c = bundle[f];
          if (!c || c.type !== "chunk" || c.isEntry || files.has(f)) return;
          files.add(f);
          c.imports.forEach(walk);
        };
        walk(app.fileName);
        const links = [...files].map((f) => `<link rel="modulepreload" crossorigin href="/dist/${f}">`).join("\n  ");
        return html.replace("</head>", `  ${links}\n</head>`);
      },
    },
  };

  // The dev server serves the cockpit under /dist/. Send the bare origin
  // there, so a launcher (OpenPort, a bookmark) opening :5181 lands on it.
  const rootToBase: PluginOption = {
    name: "root-to-base",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== "/") return next();
        res.statusCode = 302;
        res.setHeader("Location", "/dist/");
        res.end();
      });
    },
  };

  // The website preview (scripts/dev/demo.sh, `vite --mode demo`) runs with no
  // cockpit server. The office models, emoji and icons the live site carries as
  // files come straight from dashboard/public here, and /api is never proxied:
  // MSW answers it, so the preview can't reach real data.
  const demoStaticFiles: PluginOption = {
    name: "demo-static-files",
    apply: "serve",
    configureServer(server) {
      const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
      const types: Record<string, string> = {
        ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
        ".json": "application/json", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
        ".bin": "application/octet-stream", ".ktx2": "image/ktx2",
      };
      server.middlewares.use(async (req, res, next) => {
        const url = decodeURIComponent((req.url ?? "").split("?")[0]!);
        if (!/^\/(office|twemoji|icons)\//.test(url)) return next();
        const file = path.join(publicRoot, path.normalize(url));
        if (!file.startsWith(publicRoot + path.sep)) return next();
        try {
          const body = await fs.readFile(file);
          res.setHeader("Content-Type", types[path.extname(file).toLowerCase()] ?? "application/octet-stream");
          res.end(body);
        } catch { next(); }
      });
    },
  };

  return {
    root: fileURLToPath(new URL(".", import.meta.url)),
    base: demo ? "/" : "/dist/",
    // Its own optimizer cache, so the preview and dev can run side by side
    // without re-packing each other's dependencies mid-session.
    cacheDir: demo ? "node_modules/.vite-demo" : undefined,
    // esbuild reads each file's nearest tsconfig, and extension files have none: without these two
    // their Lit decorators compile the standard way and fail at runtime ("Unsupported decorator location").
    esbuild: { tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } } },
    // Cast: pnpm installs vite twice (once direct, once via @tailwindcss/vite's
    // optional peer deps lightningcss/jiti). Both are vite@6.4.2 at runtime,
    // but TypeScript sees two separate Plugin types. Cast resolves the noise.
    plugins: [tailwindcss() as PluginOption, extensionFiles, ...(demo ? [demoHtmlFixup, demoOfficeModels, demoStaticFiles, ...sitePlugins] : [precompress, preloadApp, rootToBase])],
    build: {
      outDir: demo
        ? demoOutDir
        : fileURLToPath(new URL("../public/dist", import.meta.url)),
      emptyOutDir: true,
      // Flags, city catalogues and the Lap Book's pictures and words stay cacheable files, never base64 in a bundle.
      assetsInlineLimit: (file: string, content: Buffer) => file.includes("flag-icons") || file.includes("/assets/been-to/") || file.includes("/data/lapbook/") ? false : content.length < 4096,
      target: "es2022",
      // Source maps leak the full client source. Fine for the local cockpit,
      // not for the public demo bundle.
      sourcemap: !demo,
      rollupOptions: {
        input: fileURLToPath(new URL("./index.html", import.meta.url)),
      },
    },
    server: {
      // Dev mode (scripts/dev/client.sh) sets these to 127.0.0.1:5181 → the
      // dev server on 7417. Unset, the defaults are the old ones.
      host: process.env.MANA_CLIENT_HOST || undefined,
      port: Number(process.env.MANA_CLIENT_PORT) || 5173,
      strictPort: !!process.env.MANA_CLIENT_PORT,
      // The website preview (demo data only) may be opened from the owner's phone through
      // Tailscale's HTTPS address (tailscale serve), the only way its mock API (a service
      // worker, HTTPS-only) runs on another device. Private Mana in dev stays Mac-only.
      allowedHosts: demo ? [".ts.net"] : undefined,
      // The extensions sit outside the client folder, and so do the learning paths the website shows.
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), EXTENSIONS_DIR, fileURLToPath(new URL("../../tools/learn/paths", import.meta.url))] },
      // Proxy API + SSE + WebRTC ops to the cockpit server during dev, so the
      // Lit app sees real data while building. The office models, emoji and
      // icons are served by the cockpit server too.
      proxy: demo ? undefined : Object.fromEntries(["/api", "/office/", "/twemoji/", "/icons/"].map((p) => [p, apiTarget])),
    },
    // Pre-pack the library pieces only lazily loaded panes import. Found late,
    // Vite re-packs mid-session and the open page gets 504 "Outdated Optimize
    // Dep" until a restart (the office broke this way in dev, 2026-11-29).
    optimizeDeps: {
      include: ["lit/directives/live.js"],
    },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "@shared": fileURLToPath(new URL("../src", import.meta.url)),
        // The owner's extensions (src/lib/screens.ts; docs/mana-core.md, "Extensions").
        "@extensions": EXTENSIONS_DIR,
      },
    },
  };
});
