// Run: pnpm publisher:eval [--runs N]  (needs a logged-in claude CLI; over
// ssh use the cockpit instead: POST /api/publisher/eval {runs})
import { runPublisherEval } from "../lib/publisher-eval";

const runsArg = process.argv.indexOf("--runs");
const runs = runsArg > 0 ? Math.max(1, Number(process.argv[runsArg + 1]) || 1) : 1;
void runPublisherEval(process.cwd(), runs, (line) => console.log(line));
