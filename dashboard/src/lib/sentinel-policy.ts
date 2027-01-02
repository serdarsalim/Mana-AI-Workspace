// Scope and context policy, shared by capture, migration, and recall. Pure but
// for the owner's family names (owner file "family"), read once.
import { OWNER } from "./owner";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FAMILY_WORDS = ["wife", "husband", "daughter", "fatherhood", "parenting", "marriage", "family", "eşim", "kızım", "aile",
  ...OWNER.family.map((n) => escapeRe(n.toLocaleLowerCase().normalize("NFKC")))];
const FAMILY_RE = new RegExp(`\\b(${FAMILY_WORDS.join("|")})\\b`, "iu");
export const MEMORY_DOMAINS = ["work", "family", "faith", "wellbeing", "general"] as const;
export type MemoryDomain = typeof MEMORY_DOMAINS[number];
export interface MemoryScope { domain: MemoryDomain; project?: string }
export interface ProjectAlias { name: string; aliases: string[] }

// "mana" must reach memories stored under its former name.
const projectNamed = (name: string, projects: ProjectAlias[]): string | undefined => projects.find(p => p.name === name || p.aliases.includes(name))?.name;

export function resolveScope(query: string, projects: ProjectAlias[], explicit?: Partial<MemoryScope>): MemoryScope {
  if (explicit?.project) {
    const name = explicit.project.toLowerCase();
    return { domain: "work", project: projectNamed(name, projects) ?? name };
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

/** What the extractor said one statement is about (memory-provider.ts). Either can be missing. */
export interface StatementLabels { domain?: string; project?: string }
const PERSONAL: MemoryDomain[] = ["family", "faith", "wellbeing"];

/**
 * Where one extracted statement belongs. Its own labels decide, never the text
 * it came in with: one source mixes subjects, and a batch of coding requests
 * that mentions a prayer once isn't about faith. Without labels, the
 * statement's own words decide.
 *
 * sessionProject is the project of the session it was said in. Work goes there
 * when the extractor named a project Mana doesn't know, or didn't say.
 */
export function statementScope(text: string, labels: StatementLabels, projects: ProjectAlias[], sessionProject?: string): MemoryScope {
  const domain = MEMORY_DOMAINS.find(d => d === labels.domain);
  if (domain && PERSONAL.includes(domain)) return { domain };
  const named = labels.project?.trim().toLowerCase();
  const project = named ? projectNamed(named, projects) : undefined;
  if (project) return { domain: "work", project }; // a project is work, as in resolveScope
  const scope: MemoryScope = domain ? { domain } : resolveScope(text, projects);
  // Work has no project only when the extractor said so: it was told the session's.
  const unplaced = scope.domain === "work" && !scope.project && named !== "";
  return unplaced && sessionProject ? { ...scope, project: sessionProject } : scope;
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
