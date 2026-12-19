// Toasts and confirm dialogs for the Publisher pane, instead of the browser's
// alert/confirm/prompt. Any component inside the pane calls these; the events
// bubble to <publisher-section>, which renders the toast at the bottom of the
// pane (the Notes pattern) and the dialog with the kit's <sc-dialog>.

export interface ToastAction { label: string; run: () => void }
export interface ToastDetail { text: string; action?: ToastAction; tone?: "info" | "error" }

/** A short message at the bottom of the pane, gone after a few seconds. An
 * action (Undo, Retry, Leave anyway) sits beside it. */
export function toast(from: Element, text: string, opts: { action?: ToastAction; tone?: "info" | "error" } = {}): void {
  from.dispatchEvent(new CustomEvent<ToastDetail>("publisher-toast", { detail: { text, ...opts }, bubbles: true, composed: true }));
}

export interface ConfirmOptions {
  title: string;
  body?: string;
  items?: string[]; // a short list under the body, e.g. failing checks
  confirm?: string; // the action button; without one the dialog only informs
  cancel?: string; // defaults to "Cancel", or "Close" when there's no action
  tone?: "danger" | "warning" | "primary";
}
export interface ConfirmRequest extends ConfirmOptions { resolve: (ok: boolean) => void; handled?: boolean }

/** Asks in an in-app dialog. Resolves true for the action button; Escape, the
 * backdrop, the close button and Cancel resolve false; Enter confirms. */
export function confirmDialog(from: Element, opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const detail: ConfirmRequest = { ...opts, resolve };
    from.dispatchEvent(new CustomEvent<ConfirmRequest>("publisher-confirm", { detail, bubbles: true, composed: true }));
    if (!detail.handled) resolve(false); // nobody to ask: do nothing rather than act unasked
  });
}

/** Day and time in the reader's own words: "Tue 09:00". */
export const shortWhen = (sec: number) =>
  new Date(sec * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
