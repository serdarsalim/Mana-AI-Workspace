/*
 * Mana cockpit UI primitives.
 *
 * These are vendored from Shoelace (Apache 2.0) — see individual files for
 * attribution. Importing this module registers all custom elements via their
 * side-effecting @customElement decorators, and re-exports their classes for
 * typed usage.
 */
export { ScButton } from "./sc-button.js";
export type { ScButtonVariant, ScButtonSize } from "./sc-button.js";

export { ScDialog } from "./sc-dialog.js";

export { ScPopup } from "./sc-popup.js";
export type { ScPopupPlacement } from "./sc-popup.js";

export { ScDropdown } from "./sc-dropdown.js";
export { ScMenu } from "./sc-menu.js";
export { ScMenuItem } from "./sc-menu-item.js";
export type { ScMenuItemType } from "./sc-menu-item.js";

export { ScInput } from "./sc-input.js";
export type { ScInputType, ScInputSize } from "./sc-input.js";

export { ScSelect } from "./sc-select.js";
export type { ScSelectSize } from "./sc-select.js";
export { ScOption } from "./sc-option.js";

export { ScIcon } from "./sc-icon.js";
export { ScTooltip } from "./sc-tooltip.js";
export type { ScTooltipTrigger } from "./sc-tooltip.js";
