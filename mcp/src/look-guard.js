// The guard of a look (dashboard/src/lib/whatsapp-look.ts): Claude reads a copy of an app's code there, with Read, Grep and
// Glob, and Claude Code asks this program before each call (a PreToolUse hook in the look's --settings). It lets a call
// through when everything it names is inside the folder once links are followed, and refuses all others.
//
// node look-guard.js <folder> <log>, the call as JSON on stdin. Exit 0: it may run, and its id is in the log. Exit 2: it may
// not, and stderr tells Claude why. Claude Code runs the call on any other exit code, so every failure ends in 2; and a call
// that ran without this program is missing from the log, which is how the look notices.
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The real place of a path, by the nearest part of it that exists: a link on the way there counts, wherever it leads. */
function realPlace(p) {
  let at = p;
  const rest = [];
  for (;;) {
    try { return path.join(realpathSync(at), ...rest); } catch (e) {
      const up = path.dirname(at);
      if (e?.code !== "ENOENT" || up === at) throw e;
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}

// A pattern that can leave the folder it starts in: absolute, from the home folder, or up; also inside {a,b} and (a|b).
const LEAVES = /(?:^|[{,(|])\s*[/~\\]|(?:^|[/\\{,(|])\.\.(?:$|[/\\},)|])/;

/** Why a call may not run, or "" when it may. */
export function refusal(folder, name, input) {
  const inside = (p) => {
    if (typeof p !== "string" || !p || p.includes("\0") || p.startsWith("~")) return false;
    const root = realpathSync(folder);
    const real = realPlace(path.resolve(root, p));
    return real === root || real.startsWith(root + path.sep);
  };
  const out = "Only files in this folder can be read here.";
  if (!input || typeof input !== "object") return out;
  if (name === "Read") return inside(input.file_path) ? "" : out;
  if (name !== "Grep" && name !== "Glob") return "Only Read, Grep and Glob work here.";
  if (input.path != null && !inside(input.path)) return out;
  const pattern = name === "Glob" ? input.pattern : input.glob;
  if (name === "Glob" && typeof pattern !== "string") return out;
  return pattern != null && LEAVES.test(String(pattern)) ? out : "";
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const [folder, log] = process.argv.slice(2);
    const call = JSON.parse(readFileSync(0, "utf8"));
    const why = refusal(folder, call.tool_name, call.tool_input);
    if (why) throw new Error(why);
    appendFileSync(log, `${JSON.stringify({ id: String(call.tool_use_id), tool: call.tool_name })}\n`, { mode: 0o600 });
  } catch (e) {
    process.stderr.write(`${e?.message || "refused"}\n`);
    process.exit(2);
  }
}
