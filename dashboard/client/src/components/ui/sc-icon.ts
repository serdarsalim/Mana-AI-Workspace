/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Icon holder for inline Lucide SVGs. Unlike Shoelace's sl-icon (which
 * fetches from an icon library URL), this version renders pre-registered
 * SVG strings to avoid runtime fetches. Register icons via
 * `ScIcon.register(name, svgString)` once at boot.
 *
 * Usage:
 *   import { ScIcon } from "@/components/ui";
 *   import chevronDown from "lucide-static/icons/chevron-down.svg?raw";
 *   ScIcon.register("chevron-down", chevronDown);
 *   <sc-icon name="chevron-down"></sc-icon>
 *
 * Or pass raw SVG inline via the `svg` attribute (use sparingly — sanitize).
 */
import { LitElement, html, css, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

const registry = new Map<string, string>();

@customElement("sc-icon")
export class ScIcon extends LitElement {
  static override styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 1em;
      height: 1em;
      color: currentColor;
      vertical-align: -0.125em;
    }
    :host svg {
      width: 100%;
      height: 100%;
      display: block;
      fill: var(--sc-icon-fill, none);
      stroke: currentColor;
      stroke-width: var(--sc-icon-stroke-width, 2);
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  `;

  @property() name = "";
  @property() svg = "";
  @property() label = "";

  /** Register an SVG string under a name, so <sc-icon name="..."> can render it. */
  static register(name: string, svgString: string) {
    registry.set(name, svgString);
  }

  /** Returns the registered SVG string for a name, or undefined. */
  static get(name: string): string | undefined {
    return registry.get(name);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "img");
    if (this.label) this.setAttribute("aria-label", this.label);
    else this.setAttribute("aria-hidden", "true");
  }

  override render() {
    const source = this.svg || (this.name ? registry.get(this.name) : "");
    if (!source) return nothing;
    return html`${unsafeHTML(source)}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-icon": ScIcon;
  }
}
