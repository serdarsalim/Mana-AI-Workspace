// Parses the body of a chat ops marker, `[[ops: <verb> key=value ... | free text]]`.
// Kept out of server.ts so it can be tested without starting the server.
//
// Examples:
//   "load-week 2026-W01"                     → { verb, args: { value: "2026-W01" } }
//   "add-commitment goal=3 | ship the post"  → { verb, args: { goal: "3", text: "ship the post" } }
//   "done kr=12"                             → { verb, args: { kr: "12" } }
//
// key=value pairs are read only from the part before the first pipe; everything
// after it is free text (a post body can span paragraphs and contain "x=y").

export interface ParsedOps {
  verb: string;
  args: Record<string, string>;
}

/** Index of the first "|" outside a quoted value, or -1. */
function firstPipe(s: string): number {
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') quoted = !quoted;
    else if (c === "|" && !quoted) return i;
  }
  return -1;
}

export function parseOpsMarker(body: string): ParsedOps | null {
  const trimmed = body.trim();
  const verbMatch = trimmed.match(/^([a-z-]+)(?:\s+([\s\S]*))?$/);
  const verb = verbMatch?.[1];
  if (!verb) return null;
  const rest = verbMatch[2] || "";
  const pipe = firstPipe(rest);
  const head = pipe === -1 ? rest : rest.slice(0, pipe);
  const args: Record<string, string> = {};
  for (const kv of head.matchAll(/([a-z_-]+)=("[^"]*"|\S+)/g)) {
    const key = kv[1];
    const val = kv[2];
    if (key === undefined || val === undefined) continue;
    args[key] = val.replace(/^"|"$/g, "");
  }
  if (pipe !== -1) args.text = rest.slice(pipe + 1).trim();
  // A verb with neither key=value pairs nor a pipe takes the whole rest as one value.
  const value = head.trim();
  if (pipe === -1 && !head.includes("=") && value) args.value = value;
  return { verb, args };
}

/** The chat-visible error for a marker that didn't parse. */
export function opsParseError(body: string): string {
  const flat = body.trim().replace(/\s+/g, " ");
  const shown = flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
  return `Couldn't read the action "${shown}", so nothing was changed.`;
}
