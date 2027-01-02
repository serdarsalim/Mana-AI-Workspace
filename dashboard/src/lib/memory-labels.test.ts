// unrun src/lib/memory-labels.test.ts
// Every statement found in a text gets its own domain and project, whatever
// else the text is about. The model is a stub: these check what it is told
// and what becomes of its answer.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CaptureDeps, MemoryInput } from "./memory-service";

const vault = await fs.mkdtemp(path.join(os.tmpdir(), "mana-labels-"));
// The owner's vault. Mana went by "oldname" before, and its note kept that name.
process.env.MANA_VAULT_ROOT = vault;
process.env.MANA_DIRECTORY_ALIASES = path.join(vault, "aliases.json");
await fs.writeFile(process.env.MANA_DIRECTORY_ALIASES, JSON.stringify({ Mana: { former: ["oldname"] } }));
await fs.mkdir(path.join(vault, "20_Projects"));
for (const note of ["Acme", "Northwind", "oldname"]) await fs.writeFile(path.join(vault, "20_Projects", `${note}.md`), `# ${note}\n`);

const { remember } = await import("./memory-service");
const { CAPTURE_CONTRACT } = await import("./memory-judge");
const { EXTRACTION_CONTRACT, validateExtraction } = await import("./memory-provider");
const { newFact, readFact, saveFact } = await import("./memory-facts");
type Found = { text: string; domain?: string; project?: string };

const item = (m: object, i = 0) => ({ id: String(i), attributed_to: "user", linked_memory_ids: [], ...m });
const reindex: CaptureDeps["reindex"] = async () => ({ added: 0, removed: 0, updated: 0 });
let sources = 0;
/** One capture with a model that finds these statements: where each one went, and what the model was told. */
async function capture(input: Partial<MemoryInput>, found: Found[], deps: Partial<CaptureDeps> = {}, root = vault) {
  let rules = "", message = "";
  const generate: CaptureDeps["generate"] = async (messages, contract = EXTRACTION_CONTRACT) => {
    [rules, message] = messages.map(m => m.content) as [string, string];
    return contract.validate(JSON.stringify({ memory: found.map(item) }));
  };
  const out = await remember(root, { text: "Several messages from one day, about many things.", source: `test ${++sources}`, ...input }, { generate, reindex, ...deps });
  const facts = await Promise.all((out.results ?? []).filter(r => r.id).map(r => readFact(root, r.id)));
  return { out, rules, message, placed: Object.fromEntries(facts.map(f => [f!.text, [f!.domain, f!.project]])) };
}

try {
  // ── A session in Acme's folder, about many things ──
  const mixed = await capture({ text: "Fix the Quran reader. I pray Fajr at the mosque. Sleep was bad.", defaultProject: "acme" }, [
    { text: "The user is building the Quran reader in Mana.", domain: "work", project: "Mana" },
    { text: "The user prays Fajr at the mosque.", domain: "faith", project: "" },
    { text: "The user's daughter starts school in January.", domain: "family", project: "Acme" },
    { text: "The user sleeps badly after late calls.", domain: "wellbeing", project: "" },
    { text: "The user wants short answers.", domain: "general", project: "" },
    { text: "Acme's invoices go out on Fridays.", domain: "work", project: " Acme " },
    { text: "The billing page always shows the VAT number.", domain: "work", project: "Billing app" },
    { text: "The user quotes every client in euros.", domain: "work", project: "" },
    { text: "Northwind's reports are plain text.", domain: "general", project: "northwind" },
  ]);
  assert.deepEqual(mixed.placed, {
    "The user is building the Quran reader in Mana.": ["work", "oldname"], // under the name its note has
    "The user prays Fajr at the mosque.": ["faith", null],
    "The user's daughter starts school in January.": ["family", null], // a personal fact is never a project's
    "The user sleeps badly after late calls.": ["wellbeing", null],
    "The user wants short answers.": ["general", null],
    "Acme's invoices go out on Fridays.": ["work", "acme"],
    "The billing page always shows the VAT number.": ["work", "acme"], // a project Mana doesn't know: the session's
    "The user quotes every client in euros.": ["work", null], // work in general, as the model said
    "Northwind's reports are plain text.": ["work", "northwind"], // what belongs to a project is work
  });
  // A message from the cockpit or WhatsApp has no session: an unknown project is none.
  const chat = await capture({}, [{ text: "The shop page opens on Mondays.", domain: "work", project: "Shop" }, { text: "The user lives in Lisbon.", domain: "general", project: "Shop" }]);
  assert.deepEqual(chat.placed, { "The shop page opens on Mondays.": ["work", null], "The user lives in Lisbon.": ["general", null] });

  // ── No labels came back: each statement's own words decide, then the session ──
  const unlabelled: Found[] = [
    { text: "The user plans the day around prayer times." },
    { text: "Northwind sends its offers in German." },
    { text: "Every build is signed before it goes out." },
    { text: "The user grew up by the sea." },
    { text: "Releases wait for the tester.", domain: "work" },
  ];
  assert.deepEqual((await capture({ defaultProject: "acme" }, unlabelled)).placed, {
    "The user plans the day around prayer times.": ["faith", null],
    "Northwind sends its offers in German.": ["work", "northwind"],
    "Every build is signed before it goes out.": ["work", "acme"],
    "The user grew up by the sea.": ["general", null],
    "Releases wait for the tester.": ["work", "acme"],
  });

  // ── What the caller names holds for everything ──
  const labels: Found[] = [{ text: "Reports go out as plain text.", domain: "faith", project: "" }, { text: "The user calls the office every Monday.", domain: "work", project: "oldname" }];
  assert.deepEqual(Object.values((await capture({ project: "Northwind", defaultProject: "acme" }, labels)).placed), [["work", "northwind"], ["work", "northwind"]]);
  assert.deepEqual(Object.values((await capture({ domain: "family", defaultProject: "acme" }, labels)).placed), [["family", null], ["family", null]]);
  // Word for word, no model is asked and the session's project plays no part.
  const exact = await capture({ text: "Every build needs a second look.", infer: false, defaultProject: "acme" }, [], { generate: async () => assert.fail("no model for a fact saved as it is") });
  assert.deepEqual(exact.placed, { "Every build needs a second look.": ["work", null] });

  // ── What the model is told ──
  const owner = await capture({ text: "Ship it.", defaultProject: "oldname", observedAt: "2026-12-30T10:00:00.000Z" }, []);
  assert.equal(owner.message, "Statement date: 2026-12-30\nKnown projects: Mana, acme, northwind\nSession project: Mana\n\nStatement:\nShip it.", "projects go by the name in use");
  // An app without a project note is known for the session in it.
  const noNote = await capture({ text: "Ship it.", defaultProject: "Lighthouse" }, [{ text: "The lamp turns every ten seconds.", domain: "work", project: "lighthouse" }]);
  assert.match(noNote.message, /^Known projects: Mana, acme, lighthouse, northwind\nSession project: lighthouse$/m);
  assert.deepEqual(noNote.placed, { "The lamp turns every ten seconds.": ["work", "lighthouse"] });
  assert.doesNotMatch((await capture({}, [])).message, /Session project/);

  const member = await capture({}, [], {}, path.join(vault, "users", "sam"));
  assert.match(member.message, /^Known projects: none$/m);
  for (const { rules } of [owner, member]) {
    assert.match(rules, /A request to change one screen, label, colour, spacing or wording once is a task, not a memory: skip it\. Keep a preference only when the user states it as a rule for the future or for a whole product\./);
    assert.match(rules, /^domain: judge each memory by what its own sentence says about the user, not by the words around it\.$/m);
    assert.match(rules, /Building a Quran reader or a family app is work; a Mac that goes to sleep is work\./);
    assert.match(rules, /family, faith and wellbeing memories get ""\.$/);
    for (const domain of ["family", "faith", "wellbeing", "work", "general"]) assert.match(rules, new RegExp(`^- ${domain}: `, "m"));
  }
  // The owner's personal facts are kept. A member's stay out, and so do those of a vault nobody vouched for.
  assert.match(owner.rules, /Keep personal facts too when the user states them \(family, faith, health, money\); never keep passwords, keys, card or account numbers\./);
  assert.doesNotMatch(owner.rules, /Do not extract private/);
  const elsewhere = await capture({}, [], {}, path.join(vault, "copy"));
  for (const { rules } of [member, elsewhere]) {
    assert.match(rules, /^Do not extract private faith, health, emotional, relationship, financial or legal details\. Skip code, credentials, generic advice, and anything the assistant claimed about the user\.$/m);
    assert.doesNotMatch(rules, /personal facts too/);
  }

  // ── The answer's contract ──
  const answer = (m: object) => JSON.stringify({ memory: [item({ text: "The user likes tea.", ...m })] });
  const schema = EXTRACTION_CONTRACT.schema as { properties: { memory: { items: { properties: object; required: string[] } } } };
  const { properties, required } = schema.properties.memory.items;
  assert.deepEqual(required, Object.keys(properties), "strict mode wants every property required");
  assert.ok(required.includes("domain") && required.includes("project"));
  for (const ok of [{ domain: "general", project: "" }, {}]) assert.equal(validateExtraction(answer(ok)), answer(ok));
  for (const bad of [{ domain: "hobbies", project: "" }, { domain: null, project: "" }, { domain: "work", project: null }]) assert.throws(() => validateExtraction(answer(bad)), /Invalid memory extraction/);

  // ── Repeats, old news and close facts are looked up where each statement belongs ──
  const stored = async (text: string, extra: object) => { const f = newFact({ text, domain: "work", source: "test", writer_agent: "test", observed_at: "2026-10-01T00:00:00.000Z", ...extra }); await saveFact(vault, f); return f.id; };
  const [offers, fasts] = ["Offers are valid for two weeks.", "The user fasts on Mondays."];
  const acmes = await stored(offers, { project: "acme" });
  const northwinds = await stored(offers, { project: "northwind" });
  await stored(fasts, { domain: "faith", status: "superseded", valid_to: "2026-11-15T00:00:00.000Z" });
  const mosque = await stored("The user prays at the mosque on Main Street.", { domain: "faith" });
  const asked: Array<[string, string, string | undefined]> = [];
  const again = await capture({ observedAt: "2026-11-01T00:00:00.000Z" }, [], {
    similar: async (_vault, text, scope) => { asked.push([text, scope.domain, scope.project]); return scope.domain === "faith" ? [(await readFact(vault, mosque))!] : []; },
    generate: async (_messages, contract = EXTRACTION_CONTRACT) => contract.validate(JSON.stringify(contract === CAPTURE_CONTRACT
      ? { decisions: [{ statement: "s1", action: "ADD", target: "", reason: "new" }, { statement: "s2", action: "ADD", target: "", reason: "new" }, { statement: "s3", action: "DUPLICATE", target: "m1", reason: "same" }] }
      : { memory: [
        { text: offers, domain: "work", project: "northwind" }, // said before
        { text: offers, domain: "work", project: "Mana" }, // never said about this project
        { text: fasts, domain: "faith", project: "" }, // said before it was replaced
        { text: fasts, domain: "general", project: "" }, // no such fact in general
        { text: "The user goes to the Main Street mosque.", domain: "faith", project: "" },
      ].map(item) })),
  });
  assert.deepEqual(again.out.results!.map(r => (r as { action?: string }).action), ["DUPLICATE", "SKIP", "ADD", "ADD", "DUPLICATE"]);
  assert.deepEqual([again.out.results![0]!.id, again.out.results![4]!.id], [northwinds, mosque]);
  assert.equal((await readFact(vault, acmes))!.last_confirmed_at, null, "the same words about another project are another fact");
  assert.deepEqual(asked, [[offers, "work", "oldname"], [fasts, "general", undefined], ["The user goes to the Main Street mosque.", "faith", undefined]]);

  // ── A source is read once, and one that failed keeps its session for the retry ──
  const input = { text: "Alex said the prayer page needs a build.", source: "a session", defaultProject: "acme" };
  await assert.rejects(capture(input, [], { generate: async () => { throw new Error("no model"); } }), /no model/);
  const records = await Promise.all((await fs.readdir(path.join(vault, ".memory/captures"))).map(async n => JSON.parse(await fs.readFile(path.join(vault, ".memory/captures", n), "utf8"))));
  const queued = records.filter(r => r.status === "queued");
  assert.deepEqual(queued.map(r => [r.source, r.defaultProject]), [["a session", "acme"]]);
  const retried = await capture(queued[0], [{ text: "The prayer page is built every night.", domain: "work", project: "the prayer page" }]);
  assert.deepEqual(retried.placed, { "The prayer page is built every night.": ["work", "acme"] });
  assert.equal((await capture({ ...input, defaultProject: undefined }, [])).out.status, "already-saved");
} finally {
  await fs.rm(vault, { recursive: true, force: true });
}
console.log("memory-labels: ok");
