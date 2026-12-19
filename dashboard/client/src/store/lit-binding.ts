// Bridge Zustand vanilla store ↔ Lit reactive lifecycle.
//
// Usage inside a LitElement:
//
//   class MyEl extends LitElement {
//     private unsubThreads?: () => void;
//     override connectedCallback() {
//       super.connectedCallback();
//       this.unsubThreads = bindStore(this, manaStore, (s) => s.threads);
//     }
//     override disconnectedCallback() {
//       super.disconnectedCallback();
//       this.unsubThreads?.();
//     }
//     override render() {
//       const threads = manaStore.getState().threads;
//       return html`<div>${threads.length}</div>`;
//     }
//   }
//
// `selector` extracts the slice the component cares about so we only trigger
// a render when *that* slice changes (referential equality). Pass `undefined`
// to re-render on any state change (fine for small components).

import type { ReactiveControllerHost } from "lit";
import type { StoreApi } from "zustand/vanilla";

type Selector<S, T> = (state: S) => T;

export function bindStore<S, T>(
  host: ReactiveControllerHost & { requestUpdate: () => void },
  store: StoreApi<S>,
  selector?: Selector<S, T>,
): () => void {
  let prev: T | undefined = selector ? selector(store.getState()) : undefined;
  return store.subscribe((state) => {
    if (!selector) {
      host.requestUpdate();
      return;
    }
    const next = selector(state);
    if (!Object.is(next, prev)) {
      prev = next;
      host.requestUpdate();
    }
  });
}

// Convenience controller variant: handles subscribe/unsubscribe via Lit's
// ReactiveController API. Add with `new StoreController(this, store, sel)`.
export class StoreController<S, T = unknown> {
  private host: ReactiveControllerHost;
  private store: StoreApi<S>;
  private selector?: Selector<S, T>;
  private unsubscribe?: () => void;

  constructor(host: ReactiveControllerHost, store: StoreApi<S>, selector?: Selector<S, T>) {
    this.host = host;
    this.store = store;
    this.selector = selector;
    host.addController(this);
  }
  hostConnected(): void {
    this.unsubscribe = bindStore(this.host as ReactiveControllerHost & { requestUpdate: () => void }, this.store, this.selector);
  }
  hostDisconnected(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
  get state(): S {
    return this.store.getState();
  }
}
