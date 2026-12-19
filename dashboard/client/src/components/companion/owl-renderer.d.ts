import type { OwlState } from './owl-state';
export type OwlGesture = 'tilt' | 'ruffle' | 'squint' | 'hop' | 'nod' | 'pet' | 'dizzy' | 'preen' | 'look' | 'shift' | 'stretch' | 'yawn';
export interface OwlRenderer {
  setState(state: OwlState, options?: { restart?: boolean }): Promise<void>;
  /** He picked up the branch (true) or let go (false): the owl flies after it, then lands.
   * `travel`: it flies somewhere by itself, so the branch fades while it's up. */
  hold(on: boolean, travel?: boolean): void;
  /** It can fly now: animated, motion allowed and the flight artwork loaded. */
  canFly(): boolean;
  /** Up in the air, past the takeoff and before the landing. */
  airborne(): boolean;
  /** The branch moved this many CSS pixels while carried. */
  carry(dx: number, dy: number): void;
  /** Fetch the flight artwork ahead of the first flight. */
  preload(): void;
  /** Eyes and head on a point on screen (client pixels), or null to look away. */
  lookAt(point: { x: number; y: number } | null): void;
  /** One gesture; false when it isn't the moment (busy, asleep, flying). Petting again
   * while petted holds it longer; dizzy in the air plays after the landing. */
  gesture(kind: OwlGesture, force?: boolean): boolean;
  /** Its reply is appearing (true): the beak moves and the head bobs; false when the words stop. */
  talk(on: boolean): void;
  destroy(): void;
}
export function createOwlRenderer(canvas: HTMLCanvasElement, effects: HTMLCanvasElement, options?: {
  signal?: AbortSignal;
  onUnavailable?: () => void;
  /** The WebGL context was lost: start again on a fresh canvas. */
  onLost?: () => void;
}): Promise<OwlRenderer>;
