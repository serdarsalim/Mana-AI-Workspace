// A small (i) beside a label. What it says stays out of the page until somebody asks for it: on hover (title) and on tap
// (a popover by the button, in the top layer, so no scrolling box clips it).

import { html } from "lit";
import { AsyncDirective, directive } from "lit/async-directive.js";
import "@/components/ui/sc-icon";

/** Keep native light dismissal and place the top-layer panel after it has a measurable box. */
class InfoPosition extends AsyncDirective {
  private openEvents?: AbortController;

  protected override disconnected(): void {
    this.openEvents?.abort();
  }

  render() {
    return (event: ToggleEvent) => {
      this.openEvents?.abort();
      if (event.newState !== "open") return;
      const panel = event.currentTarget as HTMLElement;
      const anchor = panel.previousElementSibling;
      if (!anchor) return;

      panel.removeAttribute("data-positioned");
      const events = this.openEvents = new AbortController();
      requestAnimationFrame(() => {
        if (events.signal.aborted || !panel.matches(":popover-open")) return;
        const inset = 8;
        const gap = 6;
        const rect = anchor.getBoundingClientRect();
        const below = window.innerHeight - inset - rect.bottom - gap;
        const above = rect.top - gap - inset;
        panel.style.maxHeight = "";
        const flip = panel.offsetHeight > below && above > below;
        panel.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
        panel.style.top = `${flip ? rect.top - gap - panel.offsetHeight : rect.bottom + gap}px`;
        panel.style.left = `${Math.max(inset, Math.min(rect.left, window.innerWidth - panel.offsetWidth - inset))}px`;
        panel.setAttribute("data-positioned", "");

        const close = () => panel.hidePopover();
        window.addEventListener("resize", close, { signal: events.signal });
        window.addEventListener("scroll", (e) => {
          if (!(e.target instanceof Node) || !panel.contains(e.target)) close();
        }, { capture: true, signal: events.signal });
      });
    };
  }
}

const infoPosition = directive(InfoPosition);

/** A small (i) beside a label: the note shows on hover (title) and on tap (a popover by the button). */
export function infoTip(id: string, text: string) {
  return html`<button type="button" class="info-tip" title=${text} aria-label=${text} popovertarget=${id}>
      <sc-icon name="lucide-info" aria-hidden="true"></sc-icon></button>
    <span id=${id} popover="auto" class="info-tip-pop" @beforetoggle=${infoPosition()}>${text}</span>`;
}
