// `node --test tools/whatsapp/test/` loads this folder as a module on Node 22 and later, which read a folder
// argument as a file rather than a pattern. package.json points here, and this brings in every test file.
// `node --test tools/whatsapp/test/*.test.mjs` runs the same tests one file per process.
import "./owner-env.mjs";
import { readdirSync } from "node:fs";

const dir = new URL(".", import.meta.url);
for (const f of readdirSync(dir).filter((name) => name.endsWith(".test.mjs")).sort()) await import(new URL(f, dir));
