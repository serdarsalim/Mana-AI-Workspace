import { html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

@customElement("been-to-inline")
export class BeenToInline extends TailwindElement {
  @property() value = "";
  @property() label = "";
  @property() placeholder = "Add a note";
  @property({ type: Number }) limit = 30000;
  @property({ type: Boolean }) multiline = true;
  @state() private editing = false;
  @state() private draft = "";
  private original = "";
  private observer?: ResizeObserver;

  override connectedCallback(): void {
    super.connectedCallback();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this);
  }
  override disconnectedCallback(): void { this.finish(); this.observer?.disconnect(); super.disconnectedCallback(); }
  override updated(changes: Map<PropertyKey, unknown>): void {
    if (changes.has("value") && !this.editing) this.draft = this.value;
    this.resize();
    if (changes.has("editing") && this.editing) {
      const input = this.querySelector<HTMLTextAreaElement>("textarea");
      input?.focus({ preventScroll: true });
      if (!this.multiline && input) input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  private resize(): void {
    const input = this.querySelector<HTMLTextAreaElement>("textarea");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }
  private emit(name: string, value: string): void {
    this.dispatchEvent(new CustomEvent(name, { detail: { value }, bubbles: true, composed: true }));
  }
  private finish(): void {
    if (!this.editing) return;
    this.editing = false;
    if (this.draft !== this.original) this.emit("inline-commit", this.draft);
  }
  private cancel(): void {
    this.draft = this.original;
    this.editing = false;
    this.emit("inline-cancel", this.original);
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }));
  }
  override render() {
    return this.editing ? html`<textarea class="bt-inline-editor" aria-label=${this.label} maxlength=${this.limit} rows="1" .value=${this.draft}
      @input=${(e: Event) => { this.draft = (e.target as HTMLTextAreaElement).value; this.resize(); this.emit("inline-input", this.draft); }}
      @blur=${this.finish} @keydown=${(e: KeyboardEvent) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.cancel(); }
        else if (e.key === "Enter" && (!this.multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); }
      }}></textarea>`
      : html`<button type="button" class="bt-inline-value ${this.draft ? "" : "is-empty"}" aria-label=${`Edit ${this.label.toLowerCase()}`} aria-description=${this.draft || this.placeholder}
        @click=${() => { this.original = this.draft; this.editing = true; }}>${this.draft || this.placeholder}</button>`;
  }
}
