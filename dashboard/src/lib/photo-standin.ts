// Photos for tests (whatsapp-pictures.test.ts, whatsapp-room.test.ts, whatsapp-assistant.test.ts), and a watcher that keeps
// them. Each is all in one colour, so a test can tell which one Claude was shown.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import type { Block } from "./claude-standin";
import type { Picture } from "./whatsapp-actions";

const COLOURS = { red: [220, 0, 0], green: [0, 220, 0], blue: [0, 0, 220], yellow: [220, 220, 0], purple: [220, 0, 220], black: [0, 0, 0], white: [255, 255, 255] };
export type Colour = keyof typeof COLOURS;

/** One as the watcher keeps it. picture: what the message that carries it says. */
export async function photo(colour: Colour, width = 1600, height = 1200): Promise<{ file: Buffer; picture: Picture }> {
  const [r, g, b] = COLOURS[colour] as [number, number, number];
  const file = await sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();
  return { file, picture: { key: `${createHash("sha256").update(file).digest("hex")}.jpg`, type: "image/jpeg" } };
}

/** The colour a picture is nearest to. */
export async function colourOf(file: Buffer): Promise<string> {
  const { channels } = await sharp(file).stats();
  const far = (c: number[]): number => c.reduce((sum, v, i) => sum + Math.abs(v - channels[i]!.mean), 0);
  return Object.entries(COLOURS).sort(([, a], [, b]) => far(a) - far(b))[0]![0];
}

/** A turn's message as a test can read it: a text as it is, a picture as its type and colour. */
export const shownIn = (content: Block[] | undefined): Promise<string[]> =>
  Promise.all((content ?? []).map(async (b) => (b.type === "image" ? `${b.source!.media_type} ${await colourOf(Buffer.from(b.source!.data, b.source!.type as "base64"))}` : b.text!)));

/** A watcher's GET /attachment over these photos. asked: the keys it was asked for, and with which secret. */
export async function photoServer(...photos: Array<{ file: Buffer; picture: Picture }>): Promise<{ url: string; asked: Array<{ key: string; secret: unknown }>; close: () => void }> {
  const asked: Array<{ key: string; secret: unknown }> = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const key = url.searchParams.get("key") ?? "";
    asked.push({ key, secret: req.headers["x-mana-secret"] });
    const had = url.pathname === "/attachment" ? photos.find((p) => p.picture.key === key) : undefined;
    res.writeHead(had ? 200 : 404, { "content-type": had?.picture.type ?? "application/json" });
    res.end(had?.file ?? JSON.stringify({ error: "File is no longer available" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, close: () => { server.close(); server.closeAllConnections(); } };
}
