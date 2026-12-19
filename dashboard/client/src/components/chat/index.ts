// Chat-pane component barrel. Importing this module registers all five
// custom elements via their side-effecting @customElement decorators and
// re-exports their classes for typed consumers.

export { SidebarThreads } from "./sidebar-threads";
export { ThreadSearch } from "./thread-search";
export { ChatTitleBar } from "./chat-title-bar";
export { ChatDeleteDialog } from "./chat-actions";
export { ChatPane } from "./chat-pane";
export { ChatMessage } from "./chat-message";
export type { ChatRole } from "./chat-message";
export { ChatComposer } from "./chat-composer";
export { AttachmentTray } from "./attachment-tray";
export type { TrayAttachment, SendAttachment, MessageAttachment } from "./types";
