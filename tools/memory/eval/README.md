# Memory recall eval

Measures whether `get_context` brings back the right memories. Every change to recall, indexing or chunking has to beat the pinned baseline before it ships.

## Run it

On the server (results quote memories, so they stay in the private `.memory/eval/`):

```bash
node tools/memory/eval/run.mjs                      # full run, compare with baseline, card on regression
node tools/memory/eval/run.mjs --pin --label "..."  # full run, pin as the new baseline
node tools/memory/eval/run.mjs --only ku-03,ku-04 --verbose   # probe: print what came back, save nothing
node --test tools/memory/eval/score.test.mjs        # scorer unit tests
cd dashboard && pnpm memory:calibrate               # replay recall tuning over a grid, print the trade-off frontier
```

`memory:calibrate` asks the cockpit once per question for every hybrid-search candidate with its scores (`/api/memory/context?explain=1`, owner only), then replays `rankRecall` (`dashboard/src/lib/memory-rank.ts`) over them for a grid of settings. It prints the settings no other setting beats on recall@5, wrong-memory and abstention at once, plus the current `RECALL_TUNING` and its neighbours. Copy a chosen setting into `RECALL_TUNING`, deploy, and confirm with `run.mjs`.

Agents' recall goes through a small model that rephrases the question and picks from the results (`dashboard/src/lib/memory-reader.ts`, why: `docs/decisions/0062-recall-reads-before-it-answers.md`). Its score moves by up to 10 points between identical runs, so the pinned baseline covers the ranking rules alone (`reader=0`), and each run scores the reader in a second pass (`--no-reader` skips it). To change its prompts or settings, run `pnpm memory:reader` in `dashboard/` on the server a few times and compare averages: it uses the cockpit for search and runs the reader from your build.

`MANA_COCKPIT_URL` points it at another endpoint (default `http://127.0.0.1:7317`). It runs nightly as the `memory-eval` job (see `dashboard/scripts/run-job.sh`).

## Questions

The dataset is the owner's own: `<extensions>/memory-eval/questions.json` (`MANA_EVAL_DATASET` or `--dataset` points elsewhere), since its questions and refs quote the owner's memories. Questions are grouped the LongMemEval way:

| group | what it checks |
|---|---|
| direct | one fact, one memory |
| multi-session | an answer spread over several memories from different sessions or files |
| knowledge-update | the newest fact wins; the superseded one (`forbidden`) must not come back |
| temporal | "what was it before X", so the older fact must still be findable |
| abstention | nothing relevant exists, so nothing should come back |

`variant` marks Turkish, paraphrased (no shared keywords) and agent-style queries (the keyword lists agents actually send, often with `project`). Most were drafted from real `get_context` calls and vault content.

A ref names a memory by `source` (path prefix) and `text` needles that must all appear, never by id, so the set survives re-indexing and re-chunking. `anyOf` accepts the same fact from either of two files. `answer` is the plain-language truth; `confirmed` flips once the owner has checked it.

Editing a question's query, scope or refs changes its hash, and the nightly comparison skips it until the next `--pin`. Notes and answers can change freely.

## Metrics

- **recall@5**: share of expected memories in the top 5, averaged over answerable questions.
- **wrong-memory rate**: share of questions with a `forbidden` ref where any superseded memory came back (anywhere in the list, since all of it lands in the agent's context).
- **abstention accuracy**: share of abstention questions that returned nothing.
- **p50/p95 latency**: end-to-end HTTP time per question, after a warm-up call.

A regression is recall@5 down more than 0.05, any rise in wrong-memory rate, any drop in abstention accuracy, or p95 at least 1.5x and 250 ms slower. It posts one `memory-eval-regression` card a day. If the change was intended, pin a new baseline. A `memory-eval-reader` card, at most one a month, says the model answered under half the questions or scored no better than the rules.

The pinned baselines and what each phase taught live beside the dataset, in `<extensions>/memory-eval/README.md`.
