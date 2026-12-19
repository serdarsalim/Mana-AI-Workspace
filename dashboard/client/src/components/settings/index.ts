// Mana cockpit settings hub.
//
// Importing this module registers the settings custom elements via their
// side-effecting @customElement decorators. Re-exports the classes for
// typed access (e.g. host code that wants to set `.section` directly).

export { SettingsPage } from "./settings-page.js";
export { SettingsGeneral } from "./settings-general.js";
export { SettingsNotifications } from "./settings-notifications.js";
