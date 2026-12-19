/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" only under the demo build (`vite build --mode demo`, see .env.demo).
   * Gates MSW startup, localStorage seeding, and the canned chat/voice teaser.
   * Undefined in the real cockpit build, where Vite statically replaces the
   * reference so the demo-only code (and the MSW chunk) tree-shakes away. */
  readonly VITE_DEMO?: string;
  /** Another backend for the visitor chat (a dev Convex deployment). */
  readonly VITE_CHAT_API?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
