declare module "foliate-js/view.js";
declare module "foliate-js/overlayer.js" {
  export class Overlayer { static highlight(rects: unknown, options?: { color?: string; padding?: number }): SVGElement }
}
