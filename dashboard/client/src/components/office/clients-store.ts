// The clients the Projects pane shows (/api/clients): one copy for the list, a project and a client's own page, read
// when the pane opens and again after every change. A change shows at once and saves behind it: the server is far away.

import { createStore } from "zustand/vanilla";
import { ApiError } from "@/api/client";
import type { Client, ClientsResponse } from "@shared/lib/projects-types";

export const clientsStore = createStore<{
  clients: Client[];
  /** Read at least once. Until then nothing can say that a project has no client. */
  loaded: boolean;
  /** Never read, and the last try didn't work. */
  failed: boolean;
}>(() => ({ clients: [], loaded: false, failed: false }));

let reading = 0; // the newest read: an older one that answers late is dropped
let saving = 0; // changes on their way: until they land, what the server says is from before them

export async function loadClients(fresh = false): Promise<void> {
  const mine = ++reading;
  try {
    const r = await fetch("/api/clients", fresh ? { cache: "no-cache" } : undefined);
    if (!r.ok) throw new Error(String(r.status));
    const { clients } = (await r.json()) as ClientsResponse;
    if (mine === reading && !saving) clientsStore.setState({ clients, loaded: true, failed: false });
  } catch {
    if (mine === reading) clientsStore.setState({ failed: !clientsStore.getState().loaded });
  }
}

/** Shows `change`, saves it with `run`, then reads the clients again. Answers what went wrong at once, or "" when it was
 *  saved and the clients are as the server has them. */
export async function saveClients(run: () => Promise<unknown>, change?: (all: Client[]) => Client[]): Promise<string> {
  const before = clientsStore.getState().clients;
  let error = "";
  saving++;
  if (change) clientsStore.setState({ clients: change(before) });
  try {
    await run();
  } catch (e) {
    // Mana's own answers are written to be read: a name that's taken, or a server that can't be reached.
    const said = e instanceof ApiError && (e.status < 500 || e.status === 503) ? (e.body as { error?: unknown } | null)?.error : null;
    error = typeof said === "string" ? said : "That wasn't saved. Check your connection and try again.";
    clientsStore.setState({ clients: before });
  }
  saving--;
  const read = loadClients(true);
  if (!error) await read;
  return error;
}
