// Where Learn's pictures come from. Core draws plain ones (plain-look.ts). An extension may bring a place to walk through
// and people with faces: it exports learnLook from its client/index.ts (lib/screens.ts).
import type { Kind, Land, Look, Thing } from "@shared/learn-path";

export interface IslandMap { seed: number; islets: { id: string; land?: Land; places: { id: string; kind: Kind; look?: Look }[] }[] }
/** lit: how bright each place is, 0 to 1. at: the place he stands at. day: 0 dusk, 1 full daylight. */
export interface IslandState { lit: Record<string, number>; at: string; day: number }
export interface IslandOptions {
  canvas: HTMLCanvasElement; map: IslandMap; state: IslandState;
  /** Reduced motion: nothing sways and nobody strolls. */
  still: boolean;
  tap(place: string): void;
  /** After every picture: labels follow the map. */
  frame(): void;
}
export interface Island {
  /** animate: he watches the lamps come on. */
  set(state: IslandState, animate?: boolean): void;
  /** Walks along the road to a place. False when another walk took over. */
  go(place: string): Promise<boolean>;
  /** "all" shows the whole path; the id of an islet or a place goes close to it. */
  view(what: string, jump?: boolean): void;
  /** Where the roof of a place, or the top of an islet, is on the canvas right now. */
  spot(id: string): { x: number; y: number; seen: boolean; zoom: number };
  cheer(place: string): void;
  /** Something covers this much of a side: the picture keeps clear of it. */
  cover(left: number, bottom: number, top?: number): void;
  rest(on: boolean): void;
  stop(): void;
}

/** The people in front of him while he speaks. */
export interface Crowd {
  /** 1 they lean in, 0 they look at their phones. */
  mood(m: number): void;
  clap(on: boolean): void;
  rest(on: boolean): void;
  stop(): void;
}

export interface LearnLook {
  island(o: IslandOptions): Promise<Island>;
  crowd(o: { canvas: HTMLCanvasElement; people: Look[]; still: boolean }): Crowd;
  /** A face, drawn as large as asked for. */
  face(who: Look | "you", size: number): HTMLCanvasElement;
  thing(name: Thing, size: number): HTMLCanvasElement | null;
}
