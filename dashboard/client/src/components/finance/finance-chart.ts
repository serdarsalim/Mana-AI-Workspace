// Thin Lit wrapper around Chart.js. Pass a ChartConfiguration via `.config`;
// the component owns the canvas and the Chart instance lifecycle (create on
// update, destroy on disconnect / before re-create). Light DOM (TailwindElement)
// so the canvas sizes against the page normally. `height` sets the box; charts
// run responsive + maintainAspectRatio:false so they fill it.
import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { Chart, ChartConfiguration, ChartType } from "chart.js";
import { TailwindElement } from "@/base/tailwind-element";

@customElement("finance-chart")
export class FinanceChart extends TailwindElement {
  // Accepts a config of any chart type (doughnut/line/bar/mixed).
  @property({ attribute: false }) config: ChartConfiguration<ChartType> | null = null;
  @property({ type: String }) height = "200px";
  @property({ type: String }) label = "Finance chart";
  private chart: Chart | null = null;

  override render() {
    // height="fill": the chart takes the host's box (give the host a height or
    // min-height and position:relative), so a stretched card can also shrink it.
    return this.height === "fill"
      ? html`<div style="position:absolute;inset:0"><canvas role="img" aria-label=${this.label}></canvas></div>`
      : html`<div style="position:relative;height:${this.height};width:100%"><canvas role="img" aria-label=${this.label}></canvas></div>`;
  }

  // Chart.js is ~200KB minified and only Finance draws charts, so it loads on
  // first use instead of riding in the main bundle every cockpit boot needs.
  // `gen` drops a stale render if config changed while the module was loading.
  private gen = 0;
  override async updated(): Promise<void> {
    const gen = ++this.gen;
    const canvas = this.querySelector("canvas");
    if (!canvas) return;
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }
    if (!this.config) return;
    const { Chart } = await import("chart.js/auto");
    if (gen !== this.gen || !this.isConnected) return;
    this.chart = new Chart(canvas, {
      ...this.config,
      options: { ...this.config.options, animation: false },
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.chart?.destroy();
    this.chart = null;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "finance-chart": FinanceChart;
  }
}
