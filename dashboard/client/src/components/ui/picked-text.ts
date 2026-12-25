// The first thing inside a <select> whose options can be longer than the box: it shows the picked one cut short with "…",
// where the browser would push the arrow out of the box (styles/main.css). An older browser ignores it.
import { html } from "lit";

export const PICKED_TEXT = html`<button type="button" tabindex="-1"><selectedcontent></selectedcontent></button>`;
