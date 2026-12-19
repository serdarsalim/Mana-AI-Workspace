import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { marked } from "marked";
import sanitize from "sanitize-html";
import { db } from "./db";
import { cleanArticle, articleMarkdown } from "./article-markdown";
export { cleanArticle, articleMarkdown };
import { prepareStoredImage, imageSize, MAX_IMAGE_BYTES } from "./image-storage";
import { OWNER } from "./owner";

// Publishing identity stays on the server, outside settings returned to clients.
export async function blogConfig(): Promise<{ url: string; token: string }> {
  let saved: { url?: string; token?: string } = {};
  try { saved = JSON.parse(await fs.readFile(path.join(os.homedir(), ".config/mana/blog.json"), "utf8")); } catch {}
  const url = (process.env.MANA_BLOG_URL || saved.url || OWNER.blogUrl || "").replace(/\/$/, "");
  const token = process.env.MANA_PUBLISH_TOKEN || saved.token || "";
  if (!token || !url) throw new Error("The blog connection is not configured.");
  if (new URL(url).protocol !== "https:") throw new Error("The blog connection needs an HTTPS URL.");
  return { url, token };
}
/** What the cockpit page may load from the owner's blog (its security rules): a Convex blog's site
 * (latest posts) and storage (article images), plus any older image hosts blog.json lists under
 * imageHosts. Needs no token; empty when no blog is set up. */
export async function blogOrigins(): Promise<{ img: string[]; connect: string[] }> {
  let saved: { url?: string; imageHosts?: unknown } = {};
  try { saved = JSON.parse(await fs.readFile(path.join(os.homedir(), ".config/mana/blog.json"), "utf8")); } catch {}
  const out = { img: [] as string[], connect: [] as string[] };
  const origin = (u: unknown) => { try { const x = new URL(String(u)); return x.protocol === "https:" ? x.origin : null; } catch { return null; } };
  const site = origin(process.env.MANA_BLOG_URL || saved.url || OWNER.blogUrl);
  if (site) {
    out.connect.push(site);
    if (site.endsWith(".convex.site")) out.img.push(site.replace(/\.convex\.site$/, ".convex.cloud"));
  }
  for (const h of Array.isArray(saved.imageHosts) ? saved.imageHosts : []) { const o = origin(h); if (o) out.img.push(o); }
  return out;
}
let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setBlogFetch(fn: typeof fetch): void { fetchImpl = fn; }
async function request<T>(method: string, route: string, body?: unknown): Promise<T> {
  const config = await blogConfig();
  const res = await fetchImpl(config.url + route, { method, redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${config.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await res.json().catch(() => ({})) as { error?: string; post?: unknown };
  if (!res.ok) throw Object.assign(new Error(res.status === 401 ? "The blog connection needs a valid publishing token." : data.error || `Blog request failed (${res.status}).`), { status: res.status });
  return (data.post ?? data) as T;
}
// The blog can rename a post's slug, never its id. Address a linked post by id,
// falling back to the stored slug for a blog that only answers by slug.
async function requestLinked<T>(method: string, r: { post_id: string | null; slug: string }, query = ""): Promise<T> {
  if (r.post_id) {
    try { return await request<T>(method, `/api/publish/${encodeURIComponent(r.post_id)}${query}`); }
    catch (e) { if ((e as { status?: number }).status !== 404) throw e; }
  }
  return request<T>(method, `/api/publish/${encodeURIComponent(r.slug)}${query}`);
}
export function tagsOf(input: unknown): string[] {
  if (typeof input === "string") { const text = input; try { input = JSON.parse(text); } catch { input = text.split(","); } }
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  return input.filter((v): v is string => typeof v === "string").map(v => v.trim()).filter(v => {
    const key = v.toLocaleLowerCase(); if (!v || seen.has(key)) return false; seen.add(key); return true;
  }).slice(0, 30);
}
const hash = (s: string) => createHash("sha256").update(s.trim()).digest("hex");
const sameTags = (a: string, b: string) => JSON.stringify(tagsOf(a).sort()) === JSON.stringify(tagsOf(b).sort());
const safeName = (name: string) => name.endsWith(".md") && !name.startsWith(".") && !/[/\\\0]/.test(name);
function file(dir: string, name: string): string { if (!safeName(name)) throw new Error("Invalid note name."); return path.join(dir, name); }
const plain = (s: string) => sanitize(s, { allowedTags: [], allowedAttributes: {} }).replace(/^\s*#{1,6}\s+/, "").replace(/[*_`]/g, "").trim();
function splitNote(md: string) {
  const lines = md.trim().split(/\r?\n/); const title = plain(lines.shift() || "");
  if (!title) throw new Error("Give the note a title before publishing.");
  const body = lines.join("\n").trim();
  if (!body) throw new Error("Add some content before publishing.");
  return { title: title.slice(0, 200), body };
}
interface LinkRow {
  user_login: string; note_name: string; note_id: string; post_id: string | null; slug: string; url: string;
  post_type: string; source_url: string | null; published: number; categories: string; synced_categories: string; synced_markdown: string; remote_hash: string;
  featured_image: string | null; synced_featured_image: string | null; remote_html: string; conflict: number; remote_missing: number; synced_at: number;
}
/** The note that writes the bio card on the owner's site's About page, about-<owner name>.md.
 *  It publishes as the site's one About post (fixed address "about"), never as an article. */
export const ABOUT_NOTE = `about-${OWNER.name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "owner"}.md`;
export interface NoteBlog { kind: string; slug: string; url: string; published: boolean; categories: string[]; featuredImage: string; dirty: boolean; conflict: boolean; missing: boolean; syncedAt: number; }
db.exec(`CREATE TABLE IF NOT EXISTS note_blog_links (
  user_login TEXT NOT NULL, note_name TEXT NOT NULL, note_id TEXT NOT NULL UNIQUE,
  post_id TEXT, post_type TEXT NOT NULL DEFAULT 'article', source_url TEXT, slug TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', published INTEGER NOT NULL DEFAULT 0,
  categories TEXT NOT NULL DEFAULT '[]', synced_categories TEXT NOT NULL DEFAULT '[]', synced_markdown TEXT NOT NULL DEFAULT '',
  remote_hash TEXT NOT NULL DEFAULT '', remote_html TEXT NOT NULL DEFAULT '', conflict INTEGER NOT NULL DEFAULT 0,
  remote_missing INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_login,note_name), UNIQUE(user_login,post_id));
CREATE TABLE IF NOT EXISTS note_blog_images (user_login TEXT NOT NULL, hash TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(user_login,hash));
CREATE TABLE IF NOT EXISTS note_blog_local_images (user_login TEXT NOT NULL, remote_url TEXT NOT NULL, file TEXT NOT NULL, PRIMARY KEY(user_login,remote_url));`);
// Conflicts belong to the two-way blog, retired: Mana is the one source (2026-12-06).
db.exec("UPDATE note_blog_links SET conflict=0 WHERE conflict=1");
// Nullable means a legacy link whose cover has not been fetched yet.
for (const column of ["featured_image", "synced_featured_image"]) {
  const columns = db.prepare("PRAGMA table_info(note_blog_links)").all() as { name: string }[];
  if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE note_blog_links ADD COLUMN ${column} TEXT`);
}
const row = (user: string, name: string) => db.prepare("SELECT * FROM note_blog_links WHERE user_login=? AND note_name=?").get(user, name) as LinkRow | undefined;
const rows = (user: string) => db.prepare("SELECT * FROM note_blog_links WHERE user_login=?").all(user) as LinkRow[];
function dirty(r: LinkRow, md: string): boolean { return hash(md) !== hash(r.synced_markdown) || !sameTags(r.categories, r.synced_categories) || ((r.featured_image ?? "") !== (r.synced_featured_image ?? "")); }
export function noteBlog(user: string, name: string, md: string): NoteBlog | null {
  const r = row(user, name); if (!r) return null;
  return { kind: r.post_type || "article", slug: r.slug, url: r.url, published: !!r.published, categories: tagsOf(r.categories), featuredImage: r.featured_image ?? r.synced_featured_image ?? "", dirty: !!r.url && dirty(r, md), conflict: !!r.conflict, missing: !!r.remote_missing, syncedAt: r.synced_at };
}
/** The About note can't be deleted here: the site's About card reads it. */
export function isAboutNote(user: string, name: string): boolean { return name === ABOUT_NOTE || row(user, name)?.post_type === "about"; }
export function moveNoteBlog(user: string, from: string, to: string): void {
  db.transaction(() => {
    const target = row(user, to);
    if (target) db.prepare("UPDATE note_blog_links SET note_name=? WHERE note_id=?").run(`.orphan/${target.note_id}`, target.note_id);
    db.prepare("UPDATE note_blog_links SET note_name=? WHERE user_login=? AND note_name=?").run(to, user, from);
  })();
}
function reserve(user: string, name: string, title: string): LinkRow {
  const existing = row(user, name); if (existing) return existing;
  const id = randomUUID();
  if (name === ABOUT_NOTE) {
    db.prepare("INSERT INTO note_blog_links (user_login,note_name,note_id,slug,post_type) VALUES (?,?,?,'about','about')").run(user, name, id);
    return row(user, name)!;
  }
  const slug = `${title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 55) || "note"}-${id.slice(0, 8)}`;
  db.prepare("INSERT INTO note_blog_links (user_login,note_name,note_id,slug) VALUES (?,?,?,?)").run(user, name, id, slug);
  return row(user, name)!;
}
export async function setNoteTags(user: string, dir: string, name: string, categories: unknown): Promise<NoteBlog> {
  const md = await fs.readFile(file(dir, name), "utf8");
  reserve(user, name, plain(md.trim().split("\n")[0] || "note"));
  db.prepare("UPDATE note_blog_links SET categories=? WHERE user_login=? AND note_name=?").run(JSON.stringify(tagsOf(categories)), user, name);
  return noteBlog(user, name, md)!;
}
export async function setNoteFeaturedImage(user: string, dir: string, name: string, source: unknown): Promise<NoteBlog> {
  if (typeof source !== "string" || source.length > 2048) throw new Error("Choose an image from the library.");
  // An empty source removes the choice; publishing then uses the note's first image.
  const local = /^\/api\/uploads\/[a-f0-9-]{36}\.(webp|png|jpe?g|gif)$/i.test(source);
  if (source && !local) { let url: URL; try { url = new URL(source); } catch { throw new Error("Choose an image from the library."); }
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("The featured image needs a public HTTPS URL."); }
  const md = await fs.readFile(file(dir, name), "utf8");
  const r = reserve(user, name, plain(md.trim().split("\n")[0] || "note"));
  db.prepare("UPDATE note_blog_links SET featured_image=? WHERE note_id=?").run(source, r.note_id);
  return noteBlog(user, name, md)!;
}
interface Post { featuredImage?: string; date?: string; updated_at?: string; post_type?: string; source_url?: string | null; id: string; slug: string; url?: string; title: string; content: string; categories: unknown; published: boolean; }
/** The first published image in an article, used as the cover when none was picked. */
export function firstImage(html: string): string {
  return html.match(/<img\b[^>]*\bsrc="(https:[^"]+)"/i)?.[1]?.replace(/&amp;/g, "&") ?? "";
}
// The site's image addresses can change without anyone editing the article: the move
// from Supabase to Convex storage rewrote every one. An article whose only difference
// is where its pictures live hasn't changed (a false "changes on both sides", 2026-12-06).
const withoutImageSources = (html: string) => html.replace(/(<img\b[^>]*?\bsrc=")[^"]*"/gi, '$1"');
const remoteHash = (p: Post) => hash(JSON.stringify([p.title, p.content, tagsOf(p.categories).sort(), p.post_type || "article", p.source_url || null]));
const inFlight = new Set<string>();
/** An image address on the cockpit itself: its public or sign-in host, or any tailnet (*.ts.net) name. */
function isCockpitAddress(src: string): boolean {
  let host: string;
  try { host = new URL(src).host.toLowerCase(); } catch { return false; }
  if (host.endsWith(".ts.net") || /\.ts\.net:\d+$/.test(host)) return true;
  return [OWNER.publicUrl, OWNER.signInUrl].some((u) => { try { return !!u && new URL(u).host.toLowerCase() === host; } catch { return false; } });
}
async function images(user: string, uploads: string, html: string): Promise<string> {
  const config = await blogConfig();
  const matches = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)];
  for (const m of matches) {
    const src = m[1]!;
    if (/^https?:/i.test(src) && !isCockpitAddress(src)) continue;
    const local = src.match(/^(?:https:\/\/[^/]+)?\/api\/uploads\/([a-f0-9-]{36}\.(?:webp|png|jpe?g|gif))$/i);
    if (!local) throw new Error("This note contains an image that cannot be published. Add it from the image library first.");
    const name = m[0].match(/\balt="([^"]+)"/i)?.[1] || local[1]!;
    let bytes: Buffer;
    try { ({ buf: bytes } = await prepareStoredImage(await fs.readFile(path.join(uploads, local[1]!)))); }
    catch (error) { throw new Error(`Could not prepare image “${name}” for the blog: ${error instanceof Error ? error.message : String(error)}`); }
    const key = createHash("sha256").update(bytes).digest("hex");
    let cached = db.prepare("SELECT url FROM note_blog_images WHERE user_login=? AND hash=?").get(user, key) as { url: string } | undefined;
    if (!cached) {
      const res = await fetchImpl(config.url + "/api/publish/image", { method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "image/webp", "X-Filename": local[1]!.replace(/\.[^.]+$/, ".webp") }, body: new Uint8Array(bytes) });
      const data = await res.json().catch(() => ({})) as { url?: string; error?: string; maxBytes?: number };
      if (!res.ok || !data.url || new URL(data.url).protocol !== "https:") {
        const detail = data.error || `HTTP ${res.status}`;
        const sizeError = res.status === 413 || /exceed|too large|size.*limit/i.test(detail);
        throw new Error(`Could not upload image “${name}” to the blog (${imageSize(bytes.length)}, WebP). ${sizeError ? `Mana's image limit is ${imageSize(MAX_IMAGE_BYTES)}; the blog's configured storage limit is ${imageSize(data.maxBytes || 400 * 1024)}. ` : ""}${sizeError ? "Blog storage rejected the image size." : detail} Your note is saved in Mana.`);
      }
      cached = { url: data.url };
      db.prepare("INSERT OR REPLACE INTO note_blog_images VALUES (?,?,?)").run(user, key, cached.url);
    }
    html = html.split(src).join(cached.url);
  }
  return html;
}
async function publicCover(user: string, uploads: string, source: string): Promise<string> {
  if (!source) return "";
  const html = await images(user, uploads, cleanArticle(`<img src="${source.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" />`));
  const match = html.match(/src="([^"]+)"/); if (!match) throw new Error("The featured image could not be uploaded.");
  return match[1]!.replace(/&amp;/g, "&");
}
// Request regeneration here so the first reader does not have to trigger it.
// The blog still owns cache invalidation; a failed warm-up must not retry a write.
async function warmArticle(url: string): Promise<void> {
  try {
    for (let i = 0; i < 3; i++) {
      const response = await fetchImpl(url, { headers: { "Cache-Control": "no-cache" }, redirect: "error", signal: AbortSignal.timeout(10_000) });
      await response.arrayBuffer();
      if (!response.ok || response.headers.get("x-vercel-cache") !== "STALE") break;
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  } catch { /* publishing is verified against the uncached API below */ }
}
export async function publishNote(user: string, dir: string, uploads: string, name: string, force = false, desiredPublished = true): Promise<NoteBlog> {
  const md = await fs.readFile(file(dir, name), "utf8"); const { title, body } = splitNote(md);
  const r = reserve(user, name, title);
  if (inFlight.has(r.note_id)) throw new Error("This article is already being published.");
  inFlight.add(r.note_id);
  try {
    let remote: Post | undefined;
    if (r.post_id && !r.remote_missing) {
      // Mana is the only place articles are written, so publishing always overwrites
      // the site's copy; nothing there is anyone's work to protect (decided 2026-12-06).
      remote = await requestLinked<Post>("GET", r);
    }
    const previousBody = r.synced_markdown.trim().split(/\r?\n/).slice(1).join("\n").trim();
    const html = r.remote_html && previousBody === body ? r.remote_html : await images(user, uploads, cleanArticle(await marked.parse(body)));
    const categories = tagsOf(r.categories);
    const chosen = await publicCover(user, uploads, r.featured_image ?? remote?.featuredImage ?? "");
    // No pick, or the cover was last taken from the body: follow the body's first
    // image, so swapping that image swaps the cover too.
    const derived = !chosen || chosen === firstImage(r.remote_html);
    const featuredImage = derived ? firstImage(html) : chosen;
    const sendCover = featuredImage || (derived && (chosen || remote?.featuredImage)) ? { featuredImage } : {};
    // Send the post id and its current slug, so a rename on the blog updates the same post.
    const result = await request<{ id: string; slug: string; url?: string; published: boolean }>("POST", "/api/publish", { id: r.post_id || undefined, slug: remote?.slug || r.slug, title, html, categories, ...sendCover, post_type: r.post_type || "article", source_url: r.source_url || undefined, published: desiredPublished, markdown: articleMarkdown(title, html) });
    const config = await blogConfig();
    // The site says where a post is read; older blogs only knew /posts/<slug>.
    const url = result.url || `${config.url}/posts/${encodeURIComponent(result.slug)}`;
    const saved = await request<Post>("GET", `/api/publish/${encodeURIComponent(result.slug)}`);
    if (saved.title !== title || saved.content !== html || !sameTags(JSON.stringify(tagsOf(saved.categories)), JSON.stringify(categories)) || !!saved.published !== desiredPublished || (saved.featuredImage || "") !== featuredImage) {
      throw new Error("The blog did not return the saved article. Your note is safe; sync from the blog before trying again.");
    }
    db.prepare(`UPDATE note_blog_links SET post_id=?,slug=?,url=?,published=?,featured_image=?,synced_featured_image=?,synced_markdown=?,synced_categories=?,remote_hash=?,remote_html=?,conflict=0,remote_missing=0,synced_at=? WHERE note_id=?`)
      .run(result.id, result.slug, url, +desiredPublished, featuredImage, featuredImage, md, JSON.stringify(categories), remoteHash({ ...result, title, content: html, categories, published: true, post_type: r.post_type, source_url: r.source_url }), html, Math.floor(Date.now()/1000), r.note_id);
    if (desiredPublished) await warmArticle(url);
    const current = db.prepare("SELECT note_name FROM note_blog_links WHERE note_id=?").get(r.note_id) as { note_name: string };
    return noteBlog(user, current.note_name, await fs.readFile(file(dir, current.note_name), "utf8"))!;
  } finally { inFlight.delete(r.note_id); }
}
export async function unpublishNote(user: string, dir: string, name: string): Promise<NoteBlog> {
  const r = row(user, name); if (!r?.post_id) throw new Error("This note has not been published to the blog.");
  await requestLinked("DELETE", r);
  db.prepare("UPDATE note_blog_links SET published=0 WHERE note_id=?").run(r.note_id);
  return noteBlog(user, name, await fs.readFile(file(dir, name), "utf8"))!;
}
export async function deleteBlogArticle(user: string, name: string): Promise<void> {
  const r = row(user, name); if (!r?.post_id) throw new Error("This note is not linked to a blog article.");
  if (r.post_type === "about") throw new Error("This note is your website's About page, so it can't be deleted.");
  if (!r.remote_missing) await requestLinked("DELETE", r, "?permanent=1");
  db.prepare("DELETE FROM note_blog_links WHERE note_id=?").run(r.note_id);
}
// Articles pulled from the public site keep their pictures in Mana's own uploads,
// so private notes never depend on the public site's storage. Only the publishing
// backend's storage is copied (Convex now, the old blog's Supabase before); other
// web images stay links. A picture that can't be fetched keeps its link and is
// retried on the next sync.
const HOSTED_IMAGE = /https:\/\/(?:[a-z0-9-]+\.convex\.cloud\/api\/storage\/[a-f0-9-]+|[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/[^\s)"'<>]+)/gi;
const hostedImages = (text: string) => [...new Set(text.match(HOSTED_IMAGE) ?? [])];
async function localImage(user: string, uploads: string, url: string): Promise<string | null> {
  const known = db.prepare("SELECT file FROM note_blog_local_images WHERE user_login=? AND remote_url=?").get(user, url) as { file: string } | undefined;
  if (known) { try { await fs.access(path.join(uploads, known.file)); return `/api/uploads/${known.file}`; } catch { /* file gone: fetch again */ } }
  try {
    const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return null;
    const { buf } = await prepareStoredImage(Buffer.from(await res.arrayBuffer()));
    const name = `${randomUUID()}.webp`;
    await fs.mkdir(uploads, { recursive: true });
    await fs.writeFile(path.join(uploads, name), buf, { mode: 0o600 });
    db.prepare("INSERT OR REPLACE INTO note_blog_local_images VALUES (?,?,?)").run(user, url, name);
    // Publishing this picture later reuses the copy already on the public site.
    if (/\.convex\.cloud\//i.test(url)) db.prepare("INSERT OR IGNORE INTO note_blog_images VALUES (?,?,?)").run(user, createHash("sha256").update(buf).digest("hex"), url);
    return `/api/uploads/${name}`;
  } catch { return null; }
}
async function localImages(user: string, uploads: string, text: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const url of hostedImages(text)) { const local = await localImage(user, uploads, url); if (local) map.set(url, local); }
  return map;
}
const withLocal = (text: string, map: Map<string, string>) => [...map].reduce((t, [remote, local]) => t.split(remote).join(local), text);
const syncs = new Map<string, Promise<{ imported: number; updated: number; conflicts: number }>>();
const lastSync = new Map<string, number>();
export function blogSyncTime(user: string): number { return lastSync.get(user) || 0; }
async function writeImported(dir: string, name: string, md: string): Promise<void> {
  const target = file(dir, name); const tmp = path.join(dir, `.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, md, "utf8"); await fs.rename(tmp, target);
}
async function syncOne(user: string, dir: string, uploads: string, post: Post, force = false, protect = false): Promise<"imported"|"updated"|"conflicts"|"same"> {
  let r = db.prepare("SELECT * FROM note_blog_links WHERE user_login=? AND post_id=?").get(user, post.id) as LinkRow | undefined;
  const config = await blogConfig(); const url = post.url || `${config.url}/posts/${encodeURIComponent(post.slug)}`;
  const remoteMd = articleMarkdown(post.title, post.content);
  const md = withLocal(remoteMd, await localImages(user, uploads, remoteMd)); const rh = remoteHash(post); const categories = JSON.stringify(tagsOf(post.categories));
  if (!r) {
    const name = `blog-${post.slug.replace(/[^a-z0-9-]/gi, "-").slice(0, 70)}-${String(post.id).slice(0,8)}.md`;
    // Exclusive creation prevents an imported article from replacing any existing note.
    try { await fs.writeFile(file(dir,name), md, { flag:"wx" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; throw new Error(`A note already uses the imported article's filename: ${name}`); }
    db.prepare(`INSERT INTO note_blog_links(user_login,note_name,note_id,post_id,post_type,source_url,slug,url,published,categories,synced_categories,synced_markdown,remote_hash,remote_html,synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(user,name,randomUUID(),post.id,post.post_type || "article",post.source_url || null,post.slug,url,+post.published,categories,categories,md,rh,post.content,Math.floor(Date.now()/1000));
    db.prepare("UPDATE note_blog_links SET featured_image=?,synced_featured_image=? WHERE user_login=? AND post_id=?").run(post.featuredImage || "", post.featuredImage || "", user, post.id);
    const date = new Date(post.updated_at || post.date || Date.now());
    if (!Number.isNaN(date.getTime())) await fs.utimes(file(dir,name),date,date);
    return "imported";
  }
  if (!safeName(r.note_name)) return "same";
  let local = ""; try { local = await fs.readFile(file(dir,r.note_name),"utf8"); } catch { /* local copy was removed */ }
  // Notes linked before pictures were kept locally: swap the links in the note and
  // its synced copy alike, so local edits and the changed state survive as they were.
  if (local && hostedImages(local + "\n" + r.synced_markdown).length) {
    const map = await localImages(user, uploads, local + "\n" + r.synced_markdown);
    const nextLocal = withLocal(local, map), nextSynced = withLocal(r.synced_markdown, map);
    if (nextLocal !== local) {
      const target = file(dir, r.note_name); const { atime, mtime } = await fs.stat(target);
      await writeImported(dir, r.note_name, nextLocal); await fs.utimes(target, atime, mtime); local = nextLocal;
    }
    if (nextSynced !== r.synced_markdown) { db.prepare("UPDATE note_blog_links SET synced_markdown=? WHERE note_id=?").run(nextSynced, r.note_id); r = row(user, r.note_name)!; }
  }
  if (r.synced_featured_image === null) {
    db.prepare("UPDATE note_blog_links SET featured_image=COALESCE(featured_image,?),synced_featured_image=? WHERE note_id=?").run(post.featuredImage || "", post.featuredImage || "", r.note_id);
    r = row(user, r.note_name)!;
  }
  if (r.remote_hash !== rh && remoteHash({ ...post, content: r.remote_html }) === r.remote_hash
    && withoutImageSources(r.remote_html) === withoutImageSources(post.content)) {
    db.prepare("UPDATE note_blog_links SET remote_hash=?,remote_html=?,conflict=0 WHERE note_id=?").run(rh, post.content, r.note_id);
    r = row(user, r.note_name)!;
  }
  const localChanged = !!local && dirty(r,local);
  const changed = r.remote_hash !== rh || r.synced_featured_image !== (post.featuredImage || "");
  // Follow a slug renamed on the blog, so later publishes and links use the live address.
  db.prepare("UPDATE note_blog_links SET published=?,remote_missing=0,slug=?,url=?,post_type=?,source_url=? WHERE note_id=?").run(+post.published,post.slug,url,post.post_type || "article",post.source_url || null,r.note_id);
  // Mana wins. Nobody edits articles on the site, so a difference there comes from
  // the backend itself (a storage move rewrote a picture or cover address). With
  // edits waiting here, keep the note as it is and only note the site's addresses;
  // a cover that wasn't changed here follows the site's new address.
  if ((localChanged || protect) && changed && !force) {
    const cover = post.featuredImage || "";
    db.prepare("UPDATE note_blog_links SET featured_image=CASE WHEN featured_image IS synced_featured_image THEN ? ELSE featured_image END,synced_featured_image=?,remote_hash=?,remote_html=?,conflict=0 WHERE note_id=?")
      .run(cover, cover, rh, post.content, r.note_id);
    return "same";
  }
  if (localChanged && !force) return "same";
  if (!changed && local && !force) return "same";
  await writeImported(dir,r.note_name,md);
  db.prepare(`UPDATE note_blog_links SET categories=?,synced_categories=?,featured_image=?,synced_featured_image=?,synced_markdown=?,remote_hash=?,remote_html=?,conflict=0,synced_at=? WHERE note_id=?`)
    .run(categories,categories,post.featuredImage || "",post.featuredImage || "",md,rh,post.content,Math.floor(Date.now()/1000),r.note_id);
  return "updated";
}
export function syncBlog(user: string, dir: string, uploads: string, activeName?: string): Promise<{ imported: number; updated: number; conflicts: number }> {
  const current=syncs.get(user); if(current)return current;
  const work=(async()=>{
    await fs.mkdir(dir,{recursive:true});
    const {posts}=await request<{posts:Post[]}>("GET","/api/publish?limit=200");
    if(posts.length>=200)throw new Error("The blog API needs pagination to mirror more than 199 articles.");
    const result={imported:0,updated:0,conflicts:0}; let index=0;
    const workers=await Promise.allSettled(Array.from({length:Math.min(4,posts.length)},async()=>{ while(index<posts.length){const summary=posts[index++]!;const post=await request<Post>("GET",`/api/publish/${encodeURIComponent(summary.slug)}`);const existing=rows(user).find(r=>r.post_id===post.id);const outcome=await syncOne(user,dir,uploads,post,false,existing?.note_name===activeName);if(outcome!=="same")result[outcome]++;} }));
    const failed=workers.find((w):w is PromiseRejectedResult=>w.status==="rejected");if(failed)throw failed.reason;
    const remoteIds=new Set(posts.map(p=>p.id));
    for(const r of rows(user)) if(r.post_id&&!remoteIds.has(r.post_id))db.prepare("UPDATE note_blog_links SET remote_missing=1,published=0 WHERE note_id=?").run(r.note_id);
    lastSync.set(user,Date.now()); return result;
  })().finally(()=>syncs.delete(user));syncs.set(user,work);return work;
}
export async function pullBlogArticle(user:string,dir:string,uploads:string,name:string):Promise<NoteBlog>{
  const r=row(user,name);if(!r?.post_id)throw new Error("This note is not linked to the blog.");
  const post=await requestLinked<Post>("GET",r);
  const local=await fs.readFile(file(dir,name),"utf8");
  if(dirty(r,local)) {
    const copy=`local-copy-${randomUUID().slice(0,8)}.md`;
    await fs.writeFile(file(dir,copy),local,{flag:"wx"});
  }
  await syncOne(user,dir,uploads,post,true);
  return noteBlog(user,name,await fs.readFile(file(dir,name),"utf8"))!;
}
export function blogTags(user:string):Array<{name:string;count:number}>{
  const counts=new Map<string,number>();for(const r of rows(user).filter(r=>safeName(r.note_name)))for(const tag of tagsOf(r.categories))counts.set(tag,(counts.get(tag)||0)+1);
  return [...counts].map(([name,count])=>({name,count})).sort((a,b)=>a.name.localeCompare(b.name));
}
export async function renameBlogTag(user:string,dir:string,from:string,to:string):Promise<{updated:number;failed:number}>{
  from=from.trim();to=to.trim();if(!from||!to)throw new Error("Give the tag a name.");
  let updated=0,failed=0;
  for(const r of rows(user).filter(r=>r.post_id&&!r.remote_missing&&tagsOf(r.categories).includes(from))){
    try{const remote=await requestLinked<Post>("GET",r);const categories=tagsOf(remote.categories).map(t=>t===from?to:t);
      await request("POST","/api/publish",{id:remote.id,slug:remote.slug,title:remote.title,html:remote.content,categories,published:remote.published,post_type:remote.post_type || "article",source_url:remote.source_url || undefined});
      // A global rename also applies to the local tag selection; body edits stay local.
      const unchanged=r.remote_hash===remoteHash(remote);
      db.prepare("UPDATE note_blog_links SET categories=?,synced_categories=?,remote_hash=?,conflict=? WHERE note_id=?").run(JSON.stringify(tagsOf(r.categories).map(t=>t===from?to:t)),JSON.stringify(tagsOf(r.synced_categories).map(t=>t===from?to:t)),unchanged?remoteHash({...remote,categories}):r.remote_hash,unchanged?r.conflict:1,r.note_id);updated++;
    }catch{failed++;}
  }
  // Local notes can have tags before their first publish.
  for(const r of rows(user).filter(r=>!r.post_id&&tagsOf(r.categories).includes(from)))db.prepare("UPDATE note_blog_links SET categories=? WHERE note_id=?").run(JSON.stringify(tagsOf(r.categories).map(t=>t===from?to:t)),r.note_id);
  return {updated,failed};
}
