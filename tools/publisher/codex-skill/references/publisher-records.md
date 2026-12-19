# Publisher records and bridge

Canonical implementation: `tools/publisher/codex-skill/` in Mana's code.
Installed at `~/.codex/skills/publisher` as a symlink to that directory.
Run `python3 ~/.codex/skills/publisher/scripts/publisher.py --help`.
The bridge connects through `ssh $MANA_SSH_HOST` (the server's SSH host, from the environment or `~/.mana/env`) to the cockpit's existing local HTTP endpoint. All DB mutations go through the cockpit. It never writes SQLite directly, changes ports, or reads tokens. Do not substitute fabricated identity headers if authentication fails.

## Read and save

`publisher.py list` returns verticals (including the `extra` learning block), drafts, source research, images, current metrics and integration availability. Redirect large results to a temporary JSON file and extract only relevant records. The bridge does not return discarded records because the current list API omits them; record negative findings in the learning block before discarding, and do not equate absence with success.

`publisher.py save /absolute/path/packet.json` creates a draft or updates a draft with the same `research.record_key` in the same vertical. Retain that stable key for retries and edits. It refuses to edit published/approved copy, preserves prior body versions, observations and research keys not replaced by the new packet. Reads and writes are sequential, not transactional across clients: use one writer per draft/vertical, re-read immediately before edits, and stop on competing changes. After an uncertain write, read by record key before retrying; do not blindly retry with a new key. Do not edit the same draft in the UI simultaneously.

A packet has this shape (fill with real values, omit unknown optional fields):

```json
{
  "verticalId": 3,
  "pillar": "teach",
  "body": "The finished post text",
  "source_url": "https://original-source.example/post",
  "source_note": "Why this source transfers, the reader payoff and business connection",
  "research": {
    "record_key": "unique-stable-key-created-once",
    "queries": ["queries actually used"],
    "items": [
      {"title": "Original source", "url": "https://original-source.example/post", "note": "Observed reception, evidence date, limitations, and why selected"},
      {"title": "Editorial decision", "url": null, "note": "Mechanism hypothesis, practical payoff, business connection, test criterion"}
    ],
    "experiment": {
      "mechanism": "Hypothesis, not a causal claim",
      "audience": "Who should care",
      "business_connection": "Relevant capability and discovery path",
      "success_criterion": "What observation would justify repeating",
      "parent_record_key": null
    },
    "sources": [],
    "observations": []
  }
}
```

`3` is illustrative only; always resolve the live vertical. Use `sources` for structured original date, platform, author, metrics, evidence URL/date, confidence and confounders. Research-only work may be recorded as a clearly titled research brief draft if the user requested research rather than finished copy; its body must explicitly say it is a research brief, not publish-ready. Do not fill the queue with every rejected candidate: keep those in the selected brief/post's research.

`research.queries` and `research.items` render in the existing Publisher research trail. Mirror the useful conclusions and results into human-readable `items` notes; arbitrary structured fields are retained for agents but not independently rendered in the UI. `source_note` appears beneath the post. Preserve and extend existing arrays when adding research; saving a new array replaces that array. Keep publication copy free of internal analysis.

## Images

`publisher.py image DRAFT_ID /absolute/path/image.png` uploads and attaches an existing final image, then verifies the stored URL. The current upload service makes a WebP preview (maximum edge 1568px, quality 80). Preserve the original final asset in `tools/publisher/assets/RECORD_KEY/` under Mana's code on the server when high-resolution originals matter and reference its absolute path in research. Don't substitute a local filesystem path into `image_url`; it needs the uploaded server URL. Uploads are not deduplicated: after uncertainty, read the draft and check before uploading again.

## Publication and measurement

`publisher.py posted DRAFT_ID https://actual-post-url` records that publication already happened. Use only after user confirmation or observed publication, never to publish. It stamps the current time on the first transition: for historical imports, store the actual original publication timestamp in research and use it for window calculations, not the generated `posted_at`. Calling it again does not reset `posted_at`.

`publisher.py metrics DRAFT_ID /absolute/path/result.json` appends a snapshot, updates supplied native metric fields and adds a visible research-trail item. Omitted metrics stay unchanged; null means unknown. Use chronological snapshots for the native latest fields. A stable observation key makes an identical retry a no-op; a correction needs a new key and a note identifying what it supersedes.

```json
{
  "observation_key": "stable-key-for-this-measurement",
  "observed_at": "2026-09-20T12:00:00Z",
  "window_hours": 168,
  "evidence": "User-provided analytics screenshot, or direct source URL",
  "metrics": {"impressions": 1200, "reactions": 20, "comments": 5, "leads": null},
  "business_outcomes": "Observed qualified enquiries or unknown, with attribution basis",
  "context": "Platform, organic/paid, audience and unusual distribution",
  "assessment": "Baseline, counterevidence, uncertainty and next test"
}
```

These numbers are examples, not a baseline. Append shares, saves, qualified replies, visits, bookings and editing time as additional fields when actually measured. Native analytics auto-sync only supplies current impressions/reactions/comments if configured; it does not automatically create historical snapshots or teach the skill. Read and record available observations during actual review work.

## Learning

`publisher.py learn VERTICAL_ID /absolute/path/learning.md` replaces only the delimited Publisher learning block in that vertical's `extra` field, preserving other owner context. Read the existing block first and update it, keeping live hypotheses and meaningful failures. This is the canonical compact learning summary. Draft research contains the underlying evidence and dated conclusions, so changes remain inspectable without a second memory system.

No general-purpose mutation option exists. The helper cannot approve, publish, generate, delete, or change posting credentials. A generated draft successfully saved in Publisher is not a published post. Failures must be reported as unsynced, not silently accepted.
