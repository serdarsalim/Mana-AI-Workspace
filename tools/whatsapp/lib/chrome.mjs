// Headless Chrome with a persistent profile, driven over raw CDP (the office-shot pattern,
// the office's screenshot tool). The profile keeps the WhatsApp Web login across restarts.
//
// It runs for weeks, so unlike office-shot it has to survive its own Chrome: a call that is waiting when
// Chrome dies fails at once instead of hanging the watcher, every call has a timeout, and a Chrome left
// behind on the profile by a killed watcher is stopped before a new one starts (it would otherwise take
// the new one's window and leave it exiting at once, forever).
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, rmSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const FALLBACK_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

// A desktop Chrome user agent carrying the installed Chrome's major version, so the page never sees
// "HeadlessChrome" and the version never falls behind the browser that runs it.
export function chromeUserAgent(chromeBin) {
  try {
    const v = /(\d+)\.\d+\.\d+\.\d+/.exec(execFileSync(chromeBin, ["--version"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }));
    if (v) return FALLBACK_UA.replace(/Chrome\/[\d.]+/, `Chrome/${v[1]}.0.0.0`);
  } catch { /* the fallback below */ }
  return FALLBACK_UA;
}

// Chrome's SingletonLock is a link to "<host>-<pid>" of the Chrome holding the profile. Stop that Chrome
// only when its command line names this very profile. The last run's DevToolsActivePort would point at
// a dead port, so it goes too.
export async function freeProfile(profile, log = () => {}) {
  rmSync(join(profile, "DevToolsActivePort"), { force: true });
  let pid = 0;
  try { pid = Number(readlinkSync(join(profile, "SingletonLock")).split("-").pop()); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  let cmd = "";
  try { cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }); } catch { return false; } // not running
  if (!cmd.includes(`--user-data-dir=${profile}`)) return false;
  log(`chrome: stopping a Chrome left on the profile (pid ${pid})`);
  try { process.kill(pid, "SIGTERM"); } catch { return false; }
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    try { process.kill(pid, 0); } catch { return true; }
  }
  try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await sleep(500);
  return true;
}

export async function launchChrome({ chromeBin, profile, userAgent, width = 1280, height = 900, locale = "en-GB", log = () => {} }) {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  await freeProfile(profile, log);
  const ua = userAgent || chromeUserAgent(chromeBin);
  const child = spawn(chromeBin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    // No Keychain prompt for a background job; WhatsApp Web keeps its login in the profile either way.
    "--use-mock-keychain", "--disable-extensions", "--disable-sync",
    // WhatsApp Web keeps syncing in a page nobody looks at.
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "--hide-scrollbars", "--mute-audio", "--disable-gpu", `--window-size=${width},${height}`, `--user-agent=${ua}`,
    `--lang=${locale}`, `--accept-lang=${locale}`, "about:blank",
  ], { stdio: "ignore" });
  let spawnError = null;
  child.on("error", (e) => { spawnError = e; }); // without a listener a missing binary would crash the watcher
  const kill = () => { try { child.kill("SIGKILL"); } catch { /* gone */ } };

  let ws;
  try {
    // Chrome picks a free port and writes it into the profile.
    let port = 0;
    const portFile = join(profile, "DevToolsActivePort");
    for (let i = 0; i < 400 && !port; i++) { // up to 40s: a busy server starts Chrome slowly
      await sleep(100);
      if (spawnError) throw new Error(`couldn't start chrome (${chromeBin}): ${spawnError.message}`);
      if (child.exitCode !== null || child.signalCode) throw new Error(`chrome exited (${child.exitCode ?? child.signalCode}) before it listened`);
      if (existsSync(portFile)) port = Number(readFileSync(portFile, "utf8").split("\n")[0]) || 0;
    }
    if (!port) throw new Error("chrome didn't open its debugging port in 40s");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10_000) })).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("chrome has no page to drive");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, no) => {
      const t = setTimeout(() => no(new Error("chrome's debugging socket didn't open")), 10_000);
      ws.onopen = () => { clearTimeout(t); ok(); };
      ws.onerror = () => { clearTimeout(t); no(new Error("couldn't reach chrome")); };
    });
  } catch (e) {
    try { ws?.close(); } catch { /* never opened */ }
    kill();
    throw e;
  }

  let seq = 0;
  let closed = false;
  const waiting = new Map();
  const fail = (why) => {
    if (closed) return;
    closed = true;
    for (const [, [, no]] of waiting) no(new Error(why));
    waiting.clear();
  };
  ws.onclose = () => fail("chrome's connection closed");
  ws.onerror = () => fail("chrome's connection failed");
  child.once("exit", (code, signal) => fail(`chrome exited (${code ?? signal})`));
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && waiting.has(m.id)) {
      const [ok, no] = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) no(new Error(m.error.message)); else ok(m.result);
    }
  };
  const cdp = (method, params = {}, timeoutMs = 30_000) => new Promise((ok, no) => {
    if (closed) return no(new Error("chrome is gone"));
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); no(new Error(`${method} got no answer in ${Math.round(timeoutMs / 1000)}s`)); }, timeoutMs);
    waiting.set(id, [(v) => { clearTimeout(timer); ok(v); }, (err) => { clearTimeout(timer); no(err); }]);
    try { ws.send(JSON.stringify({ id, method, params })); } catch (err) { waiting.delete(id); clearTimeout(timer); no(err); }
  });
  const evaluate = async (expression, timeoutMs = 60_000) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const close = async () => {
    fail("chrome closed");
    try { ws.close(); } catch { /* gone */ }
    if (child.exitCode !== null || child.signalCode) return;
    const exited = new Promise((r) => child.once("exit", () => r(true)));
    child.kill("SIGTERM");
    if (!(await Promise.race([exited, sleep(5000).then(() => false)]))) kill();
  };

  try {
    // No Runtime.enable: WhatsApp Web logs a lot, and every console line would cross the socket.
    await cdp("Page.enable");
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    // en-GB dates in the message headers (lib/parse.mjs reads other orders too, in case this doesn't hold).
    await cdp("Emulation.setLocaleOverride", { locale }).catch(() => {});
    await cdp("Emulation.setUserAgentOverride", { userAgent: ua, acceptLanguage: `${locale},en;q=0.9` }).catch(() => {});
  } catch (e) {
    await close();
    throw e;
  }
  return {
    cdp, evaluate, close, child, sleep, userAgent: ua, startedAt: Date.now(),
    alive: () => !closed && child.exitCode === null && !child.signalCode,
    navigate: (url) => cdp("Page.navigate", { url }),
    // One key press as a keyboard makes it: keyDown (carrying its text, so Enter submits) then keyUp. The
    // send's fallback when WhatsApp Web's send button can't be found.
    key: async ({ text, ...params }) => {
      await cdp("Input.dispatchKeyEvent", { ...params, type: "keyDown", ...(text ? { text } : {}) }, 5000);
      await cdp("Input.dispatchKeyEvent", { ...params, type: "keyUp" }, 5000);
    },
    // A left click at (x, y) as a mouse makes it. WhatsApp Web ignores some clicks made by page scripts (the
    // chat header that opens its contact info), so those go through here.
    click: async (x, y) => {
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, 5000);
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, 5000);
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, 5000);
    },
    screenshot: async (clip) => Buffer.from((await cdp("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) }, 20_000)).data, "base64"),
  };
}
