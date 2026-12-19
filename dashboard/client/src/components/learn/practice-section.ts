import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { renderMarkdown } from "@/lib/markdown";
import { PRACTICE_TOPIC_LIMIT, type PracticeMode, type PracticeSession, type PracticeSummary } from "@shared/learn-practice";
import "./practice-section.css";

const API = "/api/learn/practice";
const MODES = [
  { value: "understand", label: "Understand", icon: "lightbulb" },
  { value: "apply", label: "Apply", icon: "wrench" },
  { value: "rehearse", label: "Rehearse", icon: "mic" },
] as const;
const icon = (name: string) => html`<sc-icon name=${'lucide-' + name} aria-hidden="true"></sc-icon>`;

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, body && {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(typeof data?.error === "string" ? data.error : "Learn couldn't connect. Try again.");
  }
  return data as T;
}

@customElement("learn-section")
export class LearnPracticeSection extends TailwindElement {
  @state() private recent: PracticeSummary[] = [];
  @state() private loading = true;
  @state() private listFailed = false;
  @state() private topic = "";
  @state() private mode: PracticeMode = "understand";
  @state() private session: PracticeSession | null = null;
  @state() private answer = "";
  @state() private busy = "";
  @state() private error = "";

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadRecent();
  }

  private async loadRecent(): Promise<void> {
    this.loading = true;
    this.listFailed = false;
    try {
      const { sessions } = await request<{ sessions: PracticeSummary[] }>(API);
      this.recent = [...this.recent, ...sessions.filter(item => !this.recent.some(current => current.id === item.id))].slice(0, 30);
    } catch {
      this.listFailed = true;
    } finally {
      this.loading = false;
    }
  }

  private async perform(message: string, action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.error = "";
    this.busy = message;
    try {
      await action();
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Something went wrong. Try again.";
    } finally {
      this.busy = "";
    }
  }

  private focusTarget(selector: string): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(selector)?.focus());
  }

  private showSession(session: PracticeSession, updated = true): void {
    const changedExercise = this.session?.id !== session.id;
    this.session = session;
    if (changedExercise) {
      this.answer = session.answer ?? session.exercise.starterJson ?? "";
      this.focusTarget(".lp-session-title");
    }
    if (updated) this.recent = [session, ...this.recent.filter(item => item.id !== session.id)].slice(0, 30);
  }

  private create(previousId?: number): void {
    if (!previousId && !this.topic.trim()) return;
    void this.perform("Preparing your exercise…", async () => {
      const body = previousId ? { previousId } : { topic: this.topic.trim(), mode: this.mode };
      this.showSession(await request<PracticeSession>(API, body));
    });
  }

  private open(id: number): void {
    void this.perform("Opening practice…", async () => {
      this.showSession(await request<PracticeSession>(`${API}/${id}`), false);
    });
  }

  private checkAnswer(): void {
    const session = this.session;
    if (!session || !this.answer.trim()) return;
    void this.perform(session.exercise.starterJson ? "Running your payload…" : "Reading your response…", async () => {
      this.showSession(await request<PracticeSession>(`${API}/${session.id}`, {
        answer: this.answer.trim(), attempts: session.attempts,
      }));
    });
  }

  private home(): void {
    this.session = null;
    this.error = "";
    this.focusTarget("#lp-home-title");
  }

  private renderStatus() {
    return html`
      ${this.busy ? html`<p class="lp-status" role="status">${this.busy}</p>` : nothing}
      ${this.error ? html`<p class="lp-error" role="alert">${this.error}</p>` : nothing}
    `;
  }

  private renderHome() {
    const recent = this.recent[0];
    return html`
      <section class="lp-home" aria-label="Practice">
        ${recent ? html`
          <button class="lp-resume" ?disabled=${!!this.busy} @click=${() => this.open(recent.id)}>
            ${icon("play")}
            <span><strong>Continue practicing</strong><small>${recent.title}</small></span>
            ${icon("arrow-right")}
          </button>
        ` : nothing}
        <form class="lp-new" @submit=${(e: SubmitEvent) => { e.preventDefault(); this.create(); }}>
          <h2 id="lp-home-title" tabindex="-1"><label for="lp-topic">What do you want to learn?</label></h2>
          <textarea id="lp-topic" .value=${this.topic} rows="5" maxlength=${PRACTICE_TOPIC_LIMIT}
            placeholder="Describe what you want to learn, what you already know, or what you’d like to be able to do."
            @input=${(e: InputEvent) => { this.topic = (e.target as HTMLTextAreaElement).value; }} ?disabled=${!!this.busy}></textarea>
          <div class="lp-entry-actions">
            <fieldset class="lp-modes" ?disabled=${!!this.busy}>
              <legend class="sr-only">How do you want to practice?</legend>
              ${MODES.map(({ value, label, icon: symbol }) => html`
                <label>${icon(symbol)}<input type="radio" name="practice-mode" .value=${value} .checked=${this.mode === value}
                  @change=${() => { this.mode = value; }}><span>${label}</span></label>
              `)}
            </fieldset>
            <button class="lp-primary" ?disabled=${!!this.busy || !this.topic.trim()}>Start practice ${icon("arrow-right")}</button>
          </div>
        </form>
        ${this.renderStatus()}
        ${this.loading ? html`<p class="lp-status" role="status">Loading practice history…</p>` : nothing}
        ${this.listFailed ? html`<button class="lp-quiet" @click=${this.loadRecent}>Retry loading your practice history</button>` : nothing}
        ${this.recent.length > 1 ? html`
          <section class="lp-history" aria-label="Recent practice">
            <h3>Recent practice</h3>
            ${this.recent.slice(1).map(item => html`
              <button class="lp-history-row" ?disabled=${!!this.busy} @click=${() => this.open(item.id)}>
                <span><strong>${item.title}</strong><small>${item.topic}</small></span>${icon("chevron-right")}
              </button>
            `)}
          </section>
        ` : nothing}
      </section>
    `;
  }

  private renderSession(session: PracticeSession) {
    const { exercise, feedback, topic } = session;
    const showFullGoal = topic.length > 100 || topic.includes("\n");
    const blocked = !!this.busy;
    return html`
      <div><button class="lp-quiet" ?disabled=${blocked} @click=${this.home}>${icon("arrow-left")} Practice</button></div>
      <section class="lp-work" aria-labelledby="lp-session-title">
        <header>
          ${!showFullGoal ? html`<p class="lp-topic">${topic}</p>` : nothing}
          <h2 id="lp-session-title" class="lp-session-title" tabindex="-1">${exercise.title}</h2>
          ${showFullGoal ? html`<details class="lp-detail lp-learning-goal"><summary>Learning goal</summary><p>${topic}</p></details>` : nothing}
        </header>
        <form class="lp-prompt" @submit=${(e: SubmitEvent) => { e.preventDefault(); this.checkAnswer(); }}>
          <p>${exercise.prompt}</p>
          ${exercise.selfGuided ? nothing : html`
            <details class="lp-detail">
              <summary>See an example</summary>
              <div class="chat-md">${unsafeHTML(renderMarkdown(exercise.example))}</div>
            </details>
          `}
          <textarea id="lp-answer" class=${exercise.starterJson ? "lp-json" : ""} aria-label="Answer" placeholder="Answer"
            rows=${exercise.starterJson ? 8 : 4} maxlength="6000" .value=${this.answer} ?readonly=${blocked}
            spellcheck=${exercise.starterJson ? "false" : "true"}
            @input=${(e: InputEvent) => { this.answer = (e.target as HTMLTextAreaElement).value; }}></textarea>
          <div class="lp-answer-actions">
            <details class="lp-detail lp-hint">
              <summary>Hint</summary>
              <p>${exercise.hint}</p>
            </details>
            <button class="lp-primary" ?disabled=${!this.answer.trim()} aria-disabled=${blocked ? "true" : nothing}>
              ${exercise.starterJson ? "Run payload" : exercise.selfGuided ? "Review" : "Get feedback"} ${icon("arrow-right")}
            </button>
          </div>
        </form>
        <div class="lp-outcome">
          <div class="lp-feedback" role="status" aria-label=${exercise.starterJson ? "Payload result" : "Review"}>
            ${feedback ? html`
              ${exercise.selfGuided ? nothing : html`<p>${feedback.observation}</p>`}
              <p>${feedback.nextMove}</p>
            ` : nothing}
          </div>
          ${feedback ? html`
            <div class="lp-actions">
              <button class=${feedback.ready ? "lp-primary" : "lp-quiet"} ?disabled=${blocked}
                @click=${() => this.create(session.id)}>Next exercise ${icon("arrow-right")}</button>
            </div>
          ` : nothing}
          ${this.renderStatus()}
        </div>
      </section>
    `;
  }

  override render() {
    return html`
      <div class="lp-scroll">
        <div class="lp-card">
          ${this.session ? this.renderSession(this.session) : this.renderHome()}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "learn-section": LearnPracticeSection;
  }
}
