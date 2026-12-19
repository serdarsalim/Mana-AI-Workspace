import { LitElement } from "lit";

/**
 * Base class for Lit components that use Tailwind utility classes.
 * Renders to light DOM (no shadow root) so Tailwind's global stylesheet
 * applies to the component's markup without per-component style injection.
 */
export class TailwindElement extends LitElement {
  protected override createRenderRoot(): HTMLElement | DocumentFragment {
    // Light DOM: return `this` instead of attaching a shadow root.
    return this;
  }
}
