#!/usr/bin/env node
// Downloads memory search's language model (multilingual-e5-large, about 2.1 GB) into the vault's model folder,
// where the cockpit's memory index looks for it, and embeds one line to prove it loads. Run from a built release:
//   node scripts/install/fetch-model.mjs <vault>
// Without it the cockpit fetches the model on its first memory search, and that search waits for the download.
import { createRequire } from "node:module";
import path from "node:path";
const vault = process.argv[2];
if (!vault) { console.error("fetch-model: give the vault folder"); process.exit(2); }
const require = createRequire(path.resolve(import.meta.dirname, "../../dashboard/package.json"));
const { FlagEmbedding, EmbeddingModel } = require("fastembed");
const model = await FlagEmbedding.init({ model: EmbeddingModel.MLE5Large, cacheDir: path.join(vault, ".memory", "models"), showDownloadProgress: false });
for await (const batch of model.embed(["passage: Mana is ready."], 1)) {
  if (!batch[0] || batch[0].length !== 1024) { console.error("fetch-model: the model loaded but gave the wrong vector size"); process.exit(1); }
}
console.log("fetch-model: ready");
