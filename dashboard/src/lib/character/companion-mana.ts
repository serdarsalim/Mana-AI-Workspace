// The companion's glue to Mana, written against Mana's own functions but
// taking them as arguments (like mana.ts), so this repo builds and tests
// without the cockpit. INTEGRATION.md has the server.ts wiring.
//
//   planner     db.ts's planner functions, each run as the owner
//               (runAsUser), plus executeOps for the markers
//   transcript  one hidden chat thread per day (persona "companion"), so
//               Mana's chat history keeps the transcripts and memory keeps
//               the gists
//   model       mentor.ts's warm session pool (runPersistentTurn), with no
//               tools and no MCP servers
//   agent docs  the files in Settings › Agents (server.ts AGENT_DOC_FILES),
//               read and written by the server on the companion's behalf
//   notes       Notes/*.md, and his blog through notes-blog.ts (server.ts
//               passes publishNote and unpublishNote as notesBlog)
import { promises as fs } from "node:fs";
import path from "node:path";
import { Companion, type CompanionOptions } from "./companion";
import type { AgentDocMeta, AgentDocs, NoteFiles } from "./companion-docs";
import type { ShoppingStore } from "./companion-grocery";
import type { NotesBlog } from "./companion-notes";
import type { Character } from "./character";
import type { CommitmentRow, GoalRow, GoalStatus, IdeaRow, IsoWeek, KeyResultRow, ModelEvent, OpsResult, Planner, RunModel, StoredTurn, Transcript } from "./companion-types";
import { IdleExtractor, SELF_FOLDER } from "./mana";

type Id = number | bigint;

/** The db.ts functions the planner needs, as Mana exports them. */
export interface ManaPlannerDb {
  isoWeek(): IsoWeek;
  activeGoals(): GoalRow[];
  archivedGoals(): GoalRow[];
  keyResults(goalId: Id): KeyResultRow[];
  weeklyCommitments(week: IsoWeek): CommitmentRow[];
  getCommitment(id: Id): CommitmentRow | undefined;
  listIdeas(): IdeaRow[];
  createIdea(text: string): Id;
  setIdeaHidden(id: number, hidden: boolean): void;
  renameIdea(id: number, text: string): void;
  deleteIdea(id: number): void;
  reorderIdea(id: number, targetIndex: number): void;
  createWeeklyCommitment(c: { week: IsoWeek; title: string; goalId?: Id | null; keyResultId?: Id | null; owner?: "you" | "agent" }): Id;
  patchCommitment(id: Id, fields: { title?: string | null; goalId?: Id | null; keyResultId?: Id | null }): void;
  setCommitmentDone(id: Id, done: boolean): void;
  carryCommitment(id: Id, week: IsoWeek): void;
  deleteCommitment(id: Id): void;
  reorderCommitment(id: Id, targetIndex: number): void;
  patchGoal(id: Id, fields: { title?: string | null; status?: GoalStatus | null; northStar?: string | null; targetDate?: string | null }): void;
  /** New in db.ts (INTEGRATION.md): sets north_star and target_date, nulls included. */
  restoreGoalFields(id: Id, fields: { north_star: string | null; target_date: string | null }): void;
  destroyGoal(id: Id): void;
  createKeyResult(k: { goalId: Id; title: string }): Id;
  renameKeyResult(id: Id, title: string): void;
  setKeyResultDone(id: Id, done: boolean): void;
  setKeyResultTargetDate(id: Id, date: string | null): void;
  deleteKeyResult(id: Id): void;
  reorderKeyResult(id: Id, targetIndex: number): void;
}

type AsOwner = <T>(fn: () => T) => T;

export function manaPlanner(db: ManaPlannerDb, run: (body: string) => Promise<OpsResult | null> | OpsResult | null, asOwner: AsOwner): Planner {
  const o = asOwner;
  const n = (id: Id) => Number(id);
  return {
    isoWeek: () => o(() => db.isoWeek()),
    goals: () => o(() => [...db.activeGoals(), ...db.archivedGoals()]),
    keyResults: id => o(() => db.keyResults(id)),
    commitments: w => o(() => db.weeklyCommitments(w)),
    commitment: id => o(() => db.getCommitment(id)),
    ideas: () => o(() => db.listIdeas()),
    run: body => o(() => run(body)),
    createIdea: text => n(o(() => db.createIdea(text))),
    setIdeaHidden: (id, h) => o(() => db.setIdeaHidden(id, h)),
    renameIdea: (id, t) => o(() => db.renameIdea(id, t)),
    deleteIdea: id => o(() => db.deleteIdea(id)),
    reorderIdea: (id, i) => o(() => db.reorderIdea(id, i)),
    createCommitment: c => n(o(() => db.createWeeklyCommitment(c))),
    patchCommitment: (id, f) => o(() => db.patchCommitment(id, f)),
    setCommitmentDone: (id, d) => o(() => db.setCommitmentDone(id, d)),
    carryCommitment: (id, w) => o(() => db.carryCommitment(id, w)),
    deleteCommitment: id => o(() => db.deleteCommitment(id)),
    reorderCommitment: (id, i) => o(() => db.reorderCommitment(id, i)),
    patchGoal: (id, f) => o(() => db.patchGoal(id, f)),
    restoreGoalFields: (id, f) => o(() => db.restoreGoalFields(id, f)),
    destroyGoal: id => o(() => db.destroyGoal(id)),
    createKeyResult: k => n(o(() => db.createKeyResult(k))),
    renameKeyResult: (id, t) => o(() => db.renameKeyResult(id, t)),
    setKeyResultDone: (id, d) => o(() => db.setKeyResultDone(id, d)),
    setKeyResultTargetDate: (id, d) => o(() => db.setKeyResultTargetDate(id, d)),
    deleteKeyResult: id => o(() => db.deleteKeyResult(id)),
    reorderKeyResult: (id, i) => o(() => db.reorderKeyResult(id, i)),
  };
}

/** The db.ts functions the transcript needs. */
export interface ManaThreadDb {
  createThread(t: { title?: string | null; kind?: "chat"; persona: "companion" }): { id: Id };
  addMessage(m: { threadId: Id; role: "user" | "mentor"; content: string }): Id;
  getMessages(threadId: Id): Array<{ role: string; content: string; created_at: number }>;
  getSetting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

/** One chat thread per day, persona "companion", hidden from the Workshop's thread list. */
export function manaTranscript(db: ManaThreadDb, asOwner: AsOwner): Transcript {
  const key = (conversation: string) => `companion.thread.${conversation.replace(/^companion:/, "")}`;
  const threadFor = (conversation: string, create: boolean): number | null => asOwner(() => {
    const existing = Number(db.getSetting(key(conversation)));
    if (existing > 0) return existing;
    if (!create) return null;
    const id = Number(db.createThread({ title: `Mana · ${conversation.replace(/^companion:/, "")}`, kind: "chat", persona: "companion" }).id);
    db.setSetting(key(conversation), String(id));
    return id;
  });
  return {
    turns(conversation) {
      const id = threadFor(conversation, false);
      if (!id) return [];
      return asOwner(() => db.getMessages(id))
        .filter(m => (m.role === "user" || m.role === "mentor") && m.content?.trim())
        .map((m): StoredTurn => ({ role: m.role === "user" ? "user" : "assistant", text: m.content, at: new Date(m.created_at * 1000).toISOString() }));
    },
    append(conversation, turn) {
      const id = threadFor(conversation, true)!;
      asOwner(() => db.addMessage({ threadId: id, role: turn.role === "user" ? "user" : "mentor", content: turn.text }));
    },
  };
}

/** mentor.ts's runPersistentTurn, as Mana exports it after the hand edit. operator: the companion is the owner's own. */
export type RunPersistentTurn = (args: { claudeSessionId: string; resumeSession: boolean; systemPrompt: string; enrichedUserMessage: string; model?: string; effort?: string; allowedTools: string; vaultRoot: string; persona: "companion"; operator: { isOwner: true }; signal?: AbortSignal }) => AsyncIterable<ModelEvent | { type: "ops"; action: unknown }>;

/** mentor.ts's prewarmPersistentTurn: starts a session's process without a turn. */
export type PrewarmPersistentTurn = (args: { claudeSessionId: string; resumeSession: boolean; systemPrompt: string; model?: string; effort?: string; allowedTools: string; vaultRoot: string; persona: "companion"; operator: { isOwner: true } }) => void;

/** The CLI's --effort, when one is set: without it the CLI thinks at its own default. */
const effortArg = (effort?: () => string | undefined) => { const e = effort?.(); return e ? { effort: e } : {}; };

export function manaRunModel(runPersistentTurn: RunPersistentTurn, opts: { vaultRoot: string; model?: () => string | undefined; effort?: () => string | undefined }): RunModel {
  return async function* (turn) {
    for await (const ev of runPersistentTurn({ claudeSessionId: turn.sessionId, resumeSession: turn.resume, systemPrompt: turn.systemPrompt, enrichedUserMessage: turn.userMessage, model: opts.model?.(), ...effortArg(opts.effort), allowedTools: "", vaultRoot: opts.vaultRoot, persona: "companion", operator: { isOwner: true }, signal: turn.signal })) {
      if (ev.type === "text" || ev.type === "done" || ev.type === "error") yield ev as ModelEvent;
    }
  };
}

/** What the companion knows about each of Mana's agent docs, by its name
 * in Settings › Agents. The Workshop's doc has a section per tool,
 * so a tool by name opens that section; the older per-tool docs answer
 * to "old", "voice" or their file name. */
export const MANA_AGENT_DOCS: Record<string, Omit<AgentDocMeta, "file">> = {
  "house.md": { label: "Workshop", aliases: ["workshop", "house agent", "house doc"], sections: true, panes: { grocery: "Grocery", finance: "Finance", circle: "Circles", learn: "Learn", publisher: "Publisher", office: "Office", inbox: "Office", goals: "Goals", canvas: "Notes", notes: "Notes", members: "Members" } },
  "mana.md": { label: "Mana operating doc", usedBy: "voice and older chats", aliases: ["operating doc"] },
  "goals-advisor.md": { label: "Goals advisor", usedBy: "voice and older chats" },
  "grocery-keeper.md": { label: "Grocery keeper", usedBy: "voice and older chats" },
  "office-keeper.md": { label: "Projects keeper", usedBy: "voice and older chats" },
  "circle-keeper.md": { label: "Circle keeper", usedBy: "voice and older chats" },
  "learn-coach.md": { label: "Learn coach", usedBy: "voice and older chats" },
  "publisher.md": { label: "Publisher", usedBy: "voice and older chats" },
};

/** One agent doc on disk (server.ts agentDocPlace): the file, the repo root its history lives in and its path from there. */
export interface AgentDocPlace { abs: string; root: string; rel: string }

export interface ManaAgentDocsOptions {
  /** server.ts AGENT_DOC_FILES that the cockpit may write: each doc's name and its place on disk. */
  files: Record<string, AgentDocPlace>;
  /** git-history.ts commitFile, so Settings › Agents history shows the change. Its failure doesn't undo the write. */
  commit: (place: AgentDocPlace, message: string) => Promise<unknown>;
  /** After a write: Mana starts that agent's warm Workshop sessions fresh, so the change applies on its next message. */
  written?: (rel: string) => void;
  about?: Record<string, Omit<AgentDocMeta, "file">>;
}

/** Settings › Agents as the companion reaches it: only the listed files, written whole and committed. */
export function manaAgentDocs(o: ManaAgentDocsOptions): AgentDocs {
  const about = o.about ?? MANA_AGENT_DOCS;
  const place = (file: string) => {
    const f = Object.prototype.hasOwnProperty.call(o.files, file) ? o.files[file] : undefined;
    if (!f) throw new Error(`not an agent doc: ${file}`);
    return f;
  };
  return {
    list: () => Object.keys(o.files).map(file => ({ file, ...(about[file] ?? { label: file.replace(/\.md$/, "").replace(/-/g, " ").replace(/^./, c => c.toUpperCase()) }) })),
    read: async file => fs.readFile(place(file).abs, "utf8"),
    async write(file, content, message) {
      const doc = place(file);
      const { rel, abs } = doc;
      // Whole or not at all: a crash mid-write mustn't leave half a persona.
      const tmp = `${abs}.mana-${process.pid}.tmp`;
      await fs.writeFile(tmp, content, "utf8");
      await fs.rename(tmp, abs);
      try { await o.commit(doc, message); } catch (e) { console.error(`[companion] commit of ${rel} failed: ${e instanceof Error ? e.message : e}`); }
      o.written?.(rel);
    },
  };
}

export interface ManaCompanionDeps {
  character: Character;
  vaultRoot: string;
  /** What it calls him. A function is read per turn, so a settings change applies. */
  operatorName: string | (() => string);
  asOwner: AsOwner;
  db: ManaPlannerDb & ManaThreadDb;
  /** executeOps(parseOpsMarker(body)) from server.ts. */
  shopping?: ShoppingStore | null;
  executeOps: (body: string) => Promise<OpsResult | null>;
  runPersistentTurn: RunPersistentTurn;
  /** Starts the next session's model process early. Without it every new session is a cold start. */
  prewarmPersistentTurn?: PrewarmPersistentTurn;
  /** The chat model, read per turn so a settings change applies. */
  model?: () => string | undefined;
  /** Settings › Mana effort: the CLI's --effort for its replies, read per turn like the model.
   * Unset is the CLI's default, the only level the live eval has passed (low failed it, 2026-10-20). */
  effort?: () => string | undefined;
  publish: CompanionOptions["publish"];
  captureAboutHim: CompanionOptions["captureAboutHim"];
  /** Extraction once a day's conversation goes quiet. Defaults to an IdleExtractor at 30 minutes. */
  idle?: CompanionOptions["idle"];
  timeZone?: string;
  /** Phase switch: false keeps it talking only. */
  actions?: boolean;
  /** Settings › Agents (manaAgentDocs). Without it, it can't draft agent doc changes. */
  agentDocs?: AgentDocs | null;
  /** His blog, by note (notes-blog.ts). Without it, it can't publish. */
  notesBlog?: NotesBlog | null;
  noteFiles?: NoteFiles;
  /** Exact, owner-scoped inbox and Workshop message lookup. */
  messageSource?: CompanionOptions["messageSource"];
}

/** The notes pane's files: <vault>/Notes/<file>, never a path outside it.
 * A write is whole or not at all, like an agent doc's; the notes pane picks
 * it up on its next poll, or at once when the companion tells it. */
export function manaNotes(vaultRoot: string, moved?: (from: string, to: string) => void | Promise<void>): NoteFiles {
  const dir = path.join(vaultRoot, "Notes");
  const place = (file: string, trash = false) => {
    if (path.basename(file) !== file || /[\\\0]/.test(file) || !file.endsWith(".md") || file.startsWith(".")) throw new Error("invalid note name");
    return path.join(dir, ...(trash ? [".trash"] : []), file);
  };
  const real = async (file: string) => { if (!(await fs.lstat(file)).isFile()) throw new Error("not a note file"); };
  const slug = (title: string) => title.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/ı/g, "i").replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 60).replace(/-+$/, "") || "untitled";
  const title = (content: string) => content.split("\n").map(l => l.replace(/^#+\s*/, "").trim()).find(Boolean) || "Untitled";
  const free = async (folder: string, base: string) => {
    for (let i = 1; ; i++) { const file = `${base}${i === 1 ? "" : `-${i}`}.md`; try { await fs.lstat(path.join(folder, file)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return file; throw e; } }
  };
  const transfer = async (from: string, to: string) => {
    const f = from.startsWith(".trash/") ? place(from.slice(7), true) : place(from);
    const t = to.startsWith(".trash/") ? place(to.slice(7), true) : place(to);
    await real(f);
    // Exclusive target: restoring or renaming never overwrites another note.
    await fs.link(f, t);
    try { await fs.unlink(f); } catch (e) { await fs.unlink(t); throw e; }
    try { await moved?.(from, to); }
    catch (e) {
      await fs.link(t, f); await fs.unlink(t);
      await Promise.resolve().then(() => moved?.(to, from)).catch(() => {});
      throw e;
    }
  };
  const files: NoteFiles = {
    async read(file) { try { const f = place(file); await real(f); return await fs.readFile(f, "utf8"); } catch { return null; } },
    async list() {
      try { return (await fs.readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && e.name.endsWith(".md") && !e.name.startsWith(".")).map(e => e.name); }
      catch { return []; }
    },
    async write(file, content) {
      const abs = place(file);
      await real(abs);
      const tmp = `${abs}.mana-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
      try { await fs.writeFile(tmp, content, { encoding: "utf8", flag: "wx" }); await fs.rename(tmp, abs); }
      finally { await fs.unlink(tmp).catch(() => {}); }
    },
    async create(content) {
      await fs.mkdir(dir, { recursive: true });
      for (;;) {
        const name = await free(dir, slug(title(content)));
        try { await fs.writeFile(place(name), content, { encoding: "utf8", flag: "wx" }); return name; }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      }
    },
    async remove(file) {
      const trash = path.join(dir, ".trash"); await fs.mkdir(trash, { recursive: true });
      const name = await free(trash, file.replace(/\.md$/, ""));
      await transfer(file, `.trash/${name}`);
      const now = new Date(); await fs.utimes(place(name, true), now, now).catch(() => {});
      return name;
    },
    async restore(file, trashed, expected) {
      const f = place(trashed, true); await real(f);
      if (expected !== undefined && await fs.readFile(f, "utf8") !== expected) throw new Error("trashed note changed");
      await transfer(`.trash/${trashed}`, file);
    },
    async rename(file, nextTitle) {
      const before = await files.read(file); if (before === null) throw new Error("note not found");
      const lines = before.split("\n"), at = lines.findIndex(l => l.trim());
      if (at < 0) lines.push(`# ${nextTitle}`); else lines[at] = `${lines[at]!.match(/^#+\s*/)?.[0] ?? ""}${nextTitle}`;
      const next = lines.join("\n");
      const base = slug(nextTitle), oldBase = file.replace(/\.md$/, "");
      const target = oldBase === base || new RegExp(`^${base}-\\d+$`).test(oldBase) ? file : await free(dir, base);
      await files.write(file, next);
      if (target !== file) {
        try { await transfer(file, target); }
        catch (e) { await files.write(file, before); throw e; }
      }
      return target;
    },
    async move(file, target) { if (file !== target) await transfer(file, target); },
  };
  return files;
}

/** The companion as server.ts opens it. Its own records live in <vault>/70_Self/.companion/. */
export function openManaCompanion(d: ManaCompanionDeps): Companion {
  const transcript = manaTranscript(d.db, d.asOwner);
  const idle = d.idle !== undefined ? d.idle : new IdleExtractor(d.character, async conversation => (await transcript.turns(conversation)).map(t => ({ role: t.role, text: t.text })));
  const prewarm = d.prewarmPersistentTurn;
  const companion = new Companion({
    character: d.character,
    runModel: manaRunModel(d.runPersistentTurn, { vaultRoot: d.vaultRoot, model: d.model, effort: d.effort }),
    transcript,
    planner: manaPlanner(d.db, d.executeOps, d.asOwner),
    actions: d.actions ?? true,
    shopping: d.shopping ?? null,
    agentDocs: d.agentDocs ?? null,
    notes: d.noteFiles ?? manaNotes(d.vaultRoot),
    messageSource: d.messageSource,
    blog: d.notesBlog ?? null,
    dataDir: path.join(d.vaultRoot, SELF_FOLDER, ".companion"),
    operatorName: d.operatorName,
    publish: d.publish,
    captureAboutHim: d.captureAboutHim,
    idle,
    timeZone: d.timeZone,
    prewarmModel: prewarm ? s => prewarm({ claudeSessionId: s.sessionId, resumeSession: s.resume, systemPrompt: s.systemPrompt, model: d.model?.(), ...effortArg(d.effort), allowedTools: "", vaultRoot: d.vaultRoot, persona: "companion", operator: { isOwner: true } }) : undefined,
  });
  // His first message after a restart shouldn't wait for the model to start.
  if (prewarm) setTimeout(() => void companion.warmNext().catch(e => console.error(`[companion] prewarm failed: ${e instanceof Error ? e.message : e}`)), 2000).unref?.();
  return companion;
}
