# Notes and blog

Notes mirrors the owner's articles and drafts from the existing blog Publish API.
The globe beside Search filters the library and offers Sync from blog and Manage
blog tags. A note's actions menu publishes, saves a blog draft, edits tags,
unpublishes, pulls the remote version, or deletes the remote article after an
explicit confirmation. The first note line is the article title. Renaming it
keeps the existing post slug and URL.

The blog remains the remote source. Editing and autosaving a note never sends
those changes to the blog. Publish/Update or Save draft is explicit. A linked
note shows its publish state, unsent changes and public URL in the top bar.
Unpublished drafts have no public link. Imported link posts retain their type
and source URL; existing cover, date and other omitted fields stay on the blog.

## Connection

The server reads `~/.config/mana/blog.json` (mode 600), with `url` and `token`.
`MANA_BLOG_URL` and `MANA_PUBLISH_TOKEN` override them. The credential is not in
client settings or source control. Blog routes are owner-only; other Notes users
have their usual isolated notes.

## Sync and identity

`note_blog_links` in the cockpit database holds user-scoped stable note IDs,
remote post IDs/slugs, URLs, tag selections, synced source, and remote hashes.
A note rename, trash or restore moves its identity mapping. Copies get their own
identity. A slug is reserved before the first outbound request; retrying a lost
response upserts the same post instead of making another.

Initial sync imports every article, including drafts, as Markdown. Local files
preserve their remote modification dates. Sync runs on opening Notes when the
last sync is older than a minute, and on request. Clean notes can receive remote
updates. Changed notes and the currently open note are protected from remote
replacement. Conflicts are surfaced; Pull latest saves any local edits to a
separate `local-copy-*.md` note before replacing the linked copy.

Images in `/api/uploads/` are copied to the blog's public storage during an
explicit publish and cached by content hash. The stored post never points to a
private cockpit image. Only the body is converted; its first title line is not
duplicated in the article body. Incoming/outgoing HTML is sanitized.

The current remote inventory endpoint is capped at 200. Sync refuses a full
200-row response rather than pretending an incomplete inventory is complete;
the blog API needs cursor pagination before that scale. Current inventory: 23
articles at implementation time (2026-10-17).

## Checks

From `dashboard/` on the server:

```sh
pnpm typecheck
pnpm exec unrun src/lib/notes-blog.test.ts
```

The test uses a throwaway database, notes directory and fake blog. It checks
imports, owner isolation, stable identity, local/remote conflicts, local backups,
tag rename, drafts and link posts, idempotent retries, image copying, unpublish
and deletion. It never writes to the real blog. Client checks/build follow the
usual SSH deploy loop in the vault's CLAUDE.md.

## Covers and publishing verification

Choose a featured image under the note’s ⋯ menu, then publish/update. The existing image library uploads or selects the cover without inserting it into the body. Cover selection is staged locally, mirrored from existing blog articles, and preserved on title/body/tag changes. Body images remain independent. Remote cover edits participate in conflict detection.

Mana reads the saved post back from the authenticated API before marking it synced, then requests the public page to trigger any pending regeneration. Failed cache warming does not retry the publishing write. The blog must tag its public post queries with `posts` so its existing invalidation calls reach the data cache. Browser pages already open still need refreshing.
