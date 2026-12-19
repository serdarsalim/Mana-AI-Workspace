#!/usr/bin/env node
// Generate an image for a note from the chat agent's Bash, through the same
// path as the media library's Generate button: the owner's ChatGPT login,
// saved to the owner's library, about 30-40 seconds.
//
//   node dashboard/scripts/generate-image.mjs --aspect 1.91:1 "a lighthouse in fog, flat illustration, no text"
//
// Prints one <img> tag to paste into a note, in the form the notes editor
// keeps (src, width, data-align). It calls the cockpit on localhost, where an
// unidentified request is the owner, so it only works on the server itself.
const args = process.argv.slice(2);
let aspect = "1:1", align = "center";
const words = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--aspect") aspect = args[++i];
  else if (args[i] === "--align") align = args[++i];
  else words.push(args[i]);
}
const prompt = words.join(" ").trim();
if (!prompt || !["1:1", "4:5", "1.91:1"].includes(aspect) || !["left", "center", "right"].includes(align)) {
  console.error('Usage: generate-image.mjs [--aspect 1:1|4:5|1.91:1] [--align left|center|right] "what to draw"');
  process.exit(2);
}
const base = `http://127.0.0.1:${process.env.MANA_DASHBOARD_PORT || process.env.PORT || 7317}/api/media/generate`;
const fail = (msg) => { console.error(`Image generation failed: ${msg}`); process.exit(1); };

const start = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, aspect }) }).catch((e) => fail(e.message));
const body = await start.json().catch(() => ({}));
if (start.status === 409) fail("another image is already being generated; try again in a minute");
if (start.status !== 202 || !body.job?.id) fail(body.error || `HTTP ${start.status}`);
const id = body.job.id, deadline = Date.now() + 4 * 60 * 1000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 3000));
  const job = (await (await fetch(base)).json().catch(() => ({}))).job;
  if (!job || job.id !== id) fail("the job disappeared (did the cockpit restart?)");
  if (job.status === "failed") fail(job.error || "unknown error");
  if (job.status === "done" && job.item) {
    const width = Math.min(job.item.width || 720, aspect === "4:5" ? 480 : 720);
    const alt = prompt.replace(/\s+/g, " ").replace(/"/g, "'").slice(0, 120);
    console.log(`<img src="${job.item.url}" alt="${alt}" width="${width}" data-align="${align}">`);
    process.exit(0);
  }
}
fail("timed out after 4 minutes");
