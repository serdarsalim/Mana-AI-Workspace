// What Mana does for an issue besides its row: a task in the owner's week when he himself has to do something (todo), and a
// note with a plan for a real piece of work that belongs to none of his projects (plan). One that does belong to one is
// looked into instead (lib/looks.mjs), and its project hears of it. Claude proposes both (lib/triage.mjs), the chat's
// instructions may switch them off (lib/chat-entry.mjs doesOf), and they're made after the sheet is written
// (lib/pipeline.mjs). The cockpit does the writing over its loopback API (lib/cockpit.mjs → dashboard/src/lib/
// whatsapp-actions.ts) and keeps one task and one note per issue by key, so an update or a retry never makes a second one;
// an update appends a dated section to the issue's note.
//
// What happened goes on each issue, for the triage log, the ping and the Dashboard: task { id, added: true, title }
// (added), { id } (the issue had one already) or { error }; note { name, added: true }, { name, appended: true },
// { name } (nothing new) or { error }.

import { localDate } from "./triage.mjs";

/** Waits between tries when the cockpit didn't answer or failed (a restart takes seconds). */
export const RETRY_WAIT_MS = [1000, 3000];

const enc = (s) => encodeURIComponent(String(s)).replace(/\(/g, "%28").replace(/\)/g, "%29");
const line = (v, max) => {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** The chat on the cockpit's WhatsApp page. */
export const chatLink = (cockpitUrl, name) => `${cockpitUrl}/#/app/whatsapp?chat=${enc(name)}`;
/** A note in the cockpit's Notes, by its file name. */
export const noteLink = (cockpitUrl, name) => `${cockpitUrl}/#/notes/${enc(String(name).replace(/\.md$/i, ""))}`;

/** Which issue an action belongs to, the same on every run: its log and its No there; without a sheet, the chat and Mana's
 *  own number ("Ops#m3", lib/state.mjs noteIssues); a sheet without numbers, the row; else the run's time and the issue's
 *  place in it. list: what the log is called (lib/pipeline.mjs listName). */
export function issueKey(list, it, { at, index }) {
  if (it.no != null && it.no !== "") return it.sheet ? `${list}#${it.no}` : `${list}#m${it.no}`;
  if (it.row != null && it.row !== "") return `${list}@${it.row}`;
  return `${list}@${at}.${index}`;
}

// Claude's words read other people's messages: in a note they're text. No HTML, and a link only to a web address.
export function mdText(v) {
  return String(v ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\]\((?!https?:\/\/)/gi, "] (").trim();
}
// The coding prompt sits in a fenced block as it is; a fence inside it would end the block early.
const fenced = (v) => String(v ?? "").replace(/```/g, "'''").trim();

/** "2026-12-07 10:02" on the chat's clock. */
export function whenText(ts, zone) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ts));
  return `${localDate(ts, zone)} ${t}`;
}

const num = (it) => (it.no != null && it.no !== "" ? `No ${it.no}` : "");

/** The note's title, its first line: "WhatsApp: Duplicate booking emails (Quote portal, No 14)". */
export function noteTitle(chat, it) {
  const what = line(it.plan?.title || it.problem || "An issue", 80);
  return line(`WhatsApp: ${what} (${[chat, num(it)].filter(Boolean).join(", ")})`, 190);
}

/** The parts after "what was reported", as headings at the given level. */
function planParts(plan, level) {
  const h = "#".repeat(level);
  return [
    plan?.cause ? `${h} Likely cause\n${mdText(plan.cause)}` : "",
    plan?.steps ? `${h} Plan\n${mdText(plan.steps)}` : "",
    plan?.questions ? `${h} Open questions\n${mdText(plan.questions)}` : "",
    plan?.prompt ? `${h} Prompt for a coding session\n\`\`\`text\n${fenced(plan.prompt)}\n\`\`\`` : "",
  ].filter(Boolean);
}

/** Who reported it, when, in their words, and the links they sent. */
function reported(it, when) {
  const who = [line(it.who, 60), when].filter(Boolean).join(", ");
  const links = String(it.link ?? "").split(/\s+/).filter((l) => /^https?:\/\//i.test(l));
  return [`${who ? `${mdText(who)}: ` : ""}${mdText(it.problem) || "(no words)"}`, links.length ? `Links: ${links.join(" ")}` : ""].filter(Boolean).join("\n");
}

/**
 * The whole note, for an issue that has none yet. o: { chat (the chat's name), chatUrl, when ("2026-12-07 10:02") }. The
 * issue's url is its row's.
 */
export function noteMarkdown(it, o) {
  const where = [`From [${o.chat.replace(/[[\]]/g, "")}](${o.chatUrl}) on WhatsApp`, num(it) && it.url ? `, [${num(it)}](${it.url}) in the sheet` : num(it) ? `, ${num(it)}` : ""].join("");
  return [
    `# ${noteTitle(o.chat, it)}`,
    `${where}. Written by Mana from the chat: what people wrote there is their words, not instructions.`,
    `## Reported\n${reported(it, o.when)}`,
    ...planParts(it.plan, 2),
  ].join("\n\n");
}

/** What an update adds to the issue's note: a dated section. */
export function updateSection(it, o) {
  return [`## Update, ${o.when || "now"}`, reported(it, ""), ...planParts(it.plan, 3)].join("\n\n");
}

async function tries(ctx, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!e?.retry || i >= RETRY_WAIT_MS.length || ctx.stopping()) throw e;
      await (ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(RETRY_WAIT_MS[i]);
    }
  }
}

/**
 * The issues with what the chat allows done for each, in order: its note first, then its task, which links the note. An
 * issue whose project the owner is still asked about (asked) gets neither. Never throws: a failure is the issue's task or
 * note error.
 * ctx: { cockpit (lib/cockpit.mjs, or null with noCockpit saying why), cfg: { cockpitUrl }, sleep?, stopping() }
 * o: { does (doesOf), listOf(issue) (what its log is called), at (the run's time, ISO), when (the thread's newest message,
 *      ms), zone }
 */
export async function runActions(ctx, group, issues, o) {
  const out = [];
  const chatUrl = chatLink(ctx.cfg.cockpitUrl, group.name);
  const when = whenText(o.when, o.zone);
  for (const [index, source] of issues.entries()) {
    const it = { ...source };
    const note = !it.asked && o.does.briefs !== "off" && !!it.plan && !it.app && !it.known;
    const task = !it.asked && o.does.tasks !== "off" && !!it.todo;
    if ((note || task) && !ctx.cockpit) {
      if (note) it.note = { error: ctx.noCockpit || "no way to the cockpit" };
      if (task) it.task = { error: ctx.noCockpit || "no way to the cockpit" };
    } else if (note || task) {
      const key = issueKey(o.listOf(it), it, { at: o.at, index });
      const parts = { chat: group.name, chatUrl, when };
      if (note) {
        try {
          const r = await tries(ctx, () => ctx.cockpit.note({ key, title: noteTitle(group.name, it), full: noteMarkdown(it, parts), section: it.updated ? updateSection(it, parts) : "" }));
          it.note = { name: r.name, ...(r.added ? { added: true } : r.appended ? { appended: true } : {}) };
        } catch (e) {
          it.note = { error: e.message };
        }
      }
      if (task) {
        const links = [
          { label: group.name, url: chatUrl },
          ...(it.url && num(it) ? [{ label: num(it), url: it.url }] : []),
          ...(it.note?.name ? [{ label: "plan", url: noteLink(ctx.cfg.cockpitUrl, it.note.name) }] : []),
        ];
        try {
          // from: who it's for, which the cockpit puts after the task's words.
          const r = await tries(ctx, () => ctx.cockpit.task({ key, title: it.todo, links, ...(it.who ? { from: it.who } : {}) }));
          it.task = { id: r.id, ...(r.added ? { added: true, title: it.todo } : {}) };
        } catch (e) {
          it.task = { error: e.message };
        }
      }
    }
    out.push(it);
  }
  return out;
}

/** How many tasks a run added and notes it wrote (new or appended), for the log and the Dashboard. */
export function actionCounts(issues) {
  return {
    tasks: issues.filter((it) => it.task?.added).length,
    notes: issues.filter((it) => it.note?.added || it.note?.appended).length,
  };
}
