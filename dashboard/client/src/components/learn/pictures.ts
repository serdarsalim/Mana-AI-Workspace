// Faces and small pictures inside Learn's screens, from whichever look is there (look.ts).
import { ReactiveElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { Kind, Look, Thing } from "@shared/learn-path";
import { LEARN_LOOK } from "@/lib/screens";
import type { LearnLook } from "./look";
import { plainLook } from "./plain-look";
import "@/components/ui/sc-icon";
import "./icons";

/** The look in use. */
let now: LearnLook = plainLook, loading: Promise<LearnLook> | null = null;
const waiting = new Set<ReactiveElement>();
export const loadPictures = (): Promise<LearnLook> => loading ??= (LEARN_LOOK ? LEARN_LOOK().catch((e: unknown) => { console.warn("Learn's look didn't load", e); loading = null; return plainLook; }) : Promise.resolve(plainLook)).then((l) => { now = l; waiting.forEach((e) => e.requestUpdate()); waiting.clear(); return l; });

export const KIND: Record<Kind, { icon: string; name: string }> = {
  watch: { icon: "lucide-play", name: "Video" }, cards: { icon: "lucide-book-open", name: "Cards" }, pick: { icon: "lucide-split", name: "What do you say" }, sort: { icon: "lucide-shapes", name: "Sorting" }, order: { icon: "lucide-list-ordered", name: "Right order" },
  spot: { icon: "lucide-search", name: "Find the weak spots" }, talk: { icon: "lucide-messages-square", name: "Client meeting" }, speak: { icon: "lucide-mic", name: "On stage" }, teach: { icon: "lucide-presentation", name: "Teach somebody" }, do: { icon: "lucide-hammer", name: "In real life" },
};
const ICON: Record<Thing, string> = {
  book: "book-open", tools: "wrench", letter: "mail", gift: "gift", cup: "coffee", photo: "image", lamp: "lightbulb", boat: "sailboat", bridge: "link", mic: "mic", film: "clapperboard", chart: "chart-column", laptop: "laptop", medal: "medal", key: "key-round", plan: "map", people: "users", clock: "clock", coins: "coins", question: "circle-help",
};

/** Not a LitElement: that one keeps a mark of its own in the element, and a picture that is swapped takes it away. */
abstract class Picture extends ReactiveElement {
  @property({ type: Number }) size = 64;
  protected override createRenderRoot(): HTMLElement { return this; }
  override connectedCallback(): void { super.connectedCallback(); this.style.display = "inline-grid"; this.style.placeItems = "center"; if (now === plainLook) { waiting.add(this); void loadPictures(); } }
  override disconnectedCallback(): void { super.disconnectedCallback(); waiting.delete(this); }
  protected abstract make(): Element;
  protected override updated(): void { this.replaceChildren(this.make()); }
}

@customElement("learn-face")
export class LearnFace extends Picture {
  @property() who: Look | "you" = "you";
  protected make(): Element { return now.face(this.who, this.size); }
}

@customElement("learn-thing")
export class LearnThing extends Picture {
  @property() name: Thing = "gift";
  protected make(): Element {
    const drawn = now.thing(this.name, this.size); if (drawn) return drawn;
    const i = document.createElement("sc-icon"); i.setAttribute("name", `lucide-${ICON[this.name]}`); i.style.width = i.style.height = `${Math.round(this.size * .7)}px`; return i;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-face": LearnFace; "learn-thing": LearnThing } }
