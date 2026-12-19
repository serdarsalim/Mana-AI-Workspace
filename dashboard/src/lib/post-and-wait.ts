// POST an empty JSON body to the cockpit and wait for the answer, however long
// the run behind it takes.
//
// Node's fetch() gives up when no response headers arrive within 5 minutes
// (undici's headersTimeout), whatever AbortSignal.timeout says. The Sunday
// memory consolidation takes ~8 minutes, so the gardener logged "fetch failed"
// every week while the run itself finished. node:http has no such limit;
// timeoutMs is the only one.
import http from "node:http";
import https from "node:https";

export function postAndWait(url: string, headers: Record<string, string> = {}, timeoutMs = 55 * 60_000): Promise<{ ok: boolean; status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = (target.protocol === "https:" ? https : http).request(target, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      timeout: timeoutMs,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { text += chunk; });
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        resolve({ ok: status >= 200 && status < 300, status, text });
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`no answer within ${Math.round(timeoutMs / 60_000)} minutes`)));
    req.on("error", reject);
    req.end("{}");
  });
}
