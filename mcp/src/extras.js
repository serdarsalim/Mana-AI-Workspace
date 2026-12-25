// Tools from the cockpit's apps that a memory connection can carry too, in
// bundles, for a client that has no mana-cockpit connection. MANA_MCP_EXTRAS
// names the bundles, comma-separated: "goals,usage". The HTTPS endpoint sets it
// for each caller, from mcp-access.json (dashboard/src/lib/cf-mcp.ts).
//
// To offer another app: add its line here and its test in extras.test.js. An
// agent can call these from outside, with nobody asking the owner first. That's
// why finance stays out, and calendar, mail and people, and goals_delete_commitment:
// an agent hides a task, and only the owner deletes it for good.
export const EXTRAS = {
  goals: ["goals_get", "goals_add_commitment", "goals_mark_done", "goals_add_kr", "goals_create", "goals_edit_commitment", "goals_park_commitment", "goals_unpark", "goals_hide_commitment", "goals_edit", "goals_edit_kr"],
  usage: ["usage_get"],
  grocery: ["grocery_list", "grocery_add", "grocery_mark_bought", "grocery_mark_used", "grocery_remove"],
};

/** The bundles in a list of names, in the table's order. A name that isn't a bundle is dropped. */
export const knownExtras = (names) => Object.keys(EXTRAS).filter((bundle) => names.includes(bundle));

/** The tool names MANA_MCP_EXTRAS turns on, as a Set. */
export const extraTools = (value) => new Set(knownExtras(String(value || "").split(",").map((name) => name.trim())).flatMap((bundle) => EXTRAS[bundle]));
