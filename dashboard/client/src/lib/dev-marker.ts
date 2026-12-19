// The DEV marker. The server's /api/me carries env: "dev" only in dev mode
// (MANA_ENV=dev, the local copy on the Mac), so production never shows it.
// The visible "DEV" pill sits on the sidebar account card (mana-app.ts); this
// adds the tab title and the <html data-mana-env> hook, so the local copy
// can't pass for production in a tab list either.

export function showDevMarker(): void {
  document.documentElement.dataset.manaEnv = "dev";
  if (!document.title.startsWith("DEV")) document.title = `DEV · ${document.title}`;
}
