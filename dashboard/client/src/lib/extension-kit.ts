// What an extension's screens import from the client. Extensions sit outside this package, so they reach lit
// through here, not by its package name (lib/screens.ts).
export { html, nothing } from "lit";
export type { ExtensionScreen, ExtensionArt } from "./screens";
