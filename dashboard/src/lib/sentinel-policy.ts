// Scope and context policy, shared by capture, migration, and recall. Pure but
// for the owner's family names (owner file "family"), read once.
import { OWNER } from "./owner";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FAMILY_WORDS = ["wife", "husband", "daughter", "fatherhood", "parenting", "marriage", "family", "eşim", "kızım", "aile",
  ...OWNER.family.map((n) => escapeRe(n.toLocaleLowerCase().normalize("NFKC")))];
const FAMILY_RE = new RegExp(`\\b(${FAMILY_WORDS.join("|")})\\b`, "iu");
export type MemoryDomain = "work" | "family" | "faith" | "wellbeing" | "general";
export interface MemoryScope { domain: MemoryDomain; project?: string }
export interface ProjectAlias { name: string; aliases: string[] }

export function resolveScope(query: string, projects: ProjectAlias[], explicit?: Partial<MemoryScope>): MemoryScope {
  if (explicit?.project) {
    // "mana" asked explicitly must reach memories stored under its former name.
    const name = explicit.project.toLowerCase();
    return { domain: "work", project: projects.find(p => p.name === name || p.aliases.includes(name))?.name ?? name };
  }
  if (explicit?.domain) return { domain: explicit.domain };
  const q = query.toLocaleLowerCase().normalize("NFKC");
  // A frank family or spiritual discussion must not inherit the open work pane.
  if (/\b(dua|du[aâ]|allah|muslim|islam|prayer|salah|namaz|iman|quran|kur.?an|faith|religion|ibadet)\b/iu.test(q)) return { domain: "faith" };
  if (FAMILY_RE.test(q)) return { domain: "family" };
  if (/\b(feelings?|anxious|depressed|discouraged|overwhelmed|health|sleep|burnout|wellbeing|duygular|sağlık)\b/iu.test(q)) return { domain: "wellbeing" };
  for (const p of projects) {
    if (p.aliases.some(a => a && new RegExp(`(^|[^\\p{L}\\p{N}])${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu").test(q))) {
      return { domain: "work", project: p.name };
    }
  }
  if (/\b(code|build|deploy|engineering|automation|business|product|client|work|design|typescript|software)\b/iu.test(q)) return { domain: "work" };
  return { domain: "general" };
}

export function visibleInScope(metadata: Record<string, unknown>, scope: MemoryScope): boolean {
  if (metadata.status === "pending" || metadata.status === "superseded") return false;
  const domain = metadata.domain ?? "general";
  const project = metadata.project;
  if (project) return scope.project === project;
  return domain === "general" || domain === scope.domain;
}

// Byte accounting is deliberately conservative. Never chop a memory mid-sentence.
export function fitContext<T>(items: T[], render: (item: T) => string, budgetBytes: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (const item of items) {
    const size = Buffer.byteLength(render(item), "utf8") + 2;
    if (used + size > budgetBytes) continue;
    kept.push(item);
    used += size;
  }
  return kept;
}

export function splitMemoryDocument(body: string): Array<{ text: string; heading: string; line: number; date?: string }> {
  const out: Array<{ text: string; heading: string; line: number; date?: string }> = [];
  let heading = "";
  let date: string | undefined;
  let paragraph: string[] = [];
  let start = 1;
  const flush = () => {
    const text = paragraph.join(" ").trim();
    if (text.length >= 25) out.push({ text, heading, line: start, date });
    paragraph = [];
  };
  for (const [i, line] of body.split(/\r?\n/).entries()) {
    if (/^#{1,6} /.test(line)) { flush(); heading = line.replace(/^#+ /, "").trim(); const dated = heading.match(/^(\d{4}-\d{2}-\d{2})\b/); if (dated) date = dated[1]; }
    else if (!line.trim()) flush();
    else if (/^[-*] /.test(line)) { flush(); start = i + 1; paragraph = [line.replace(/^[-*] /, "")]; }
    else { if (!paragraph.length) start = i + 1; paragraph.push(line.trim()); }
  }
  flush();
  // Keep units complete and bounded. Oversized old tables/code are not personal memories.
  return out.filter(x => Buffer.byteLength(x.text) <= 4000 && !x.text.startsWith("Workdir:"));
}
