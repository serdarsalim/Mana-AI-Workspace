import { LitElement, css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import type { PropertyValues } from 'lit';
import type { OwlGesture, OwlRenderer } from './owl-renderer.js';
import { isOwlState, type OwlState } from './owl-state';

/** A decorative animated sprite. Its parent owns interaction and state.
 * The canvas reaches well past the element's box (VIEW in owl-renderer.js),
 * so the owl can fly out of it; it never takes pointer events. */
@customElement('mana-owl')
export class ManaOwl extends LitElement {
  @property() state: OwlState = 'idle';
  @property({type:Number}) trigger = 0;
  @state() private ready = false;
  @query('canvas.art') private art!: HTMLCanvasElement;
  @query('canvas.effects') private effects!: HTMLCanvasElement;
  private renderer: OwlRenderer|undefined;
  private abort: AbortController|undefined;
  private generation = 0;
  private preloadTimer: ReturnType<typeof setTimeout>|undefined;
  /** A lost WebGL context: it starts again on fresh canvases, soon, then later, up to three times. */
  @state() private canvases = 0;
  private restarts = 0;
  private startedAt = 0;
  private restartTimer: ReturnType<typeof setTimeout>|undefined;
  static override styles = css`
    :host{display:block;width:100%;height:100%;pointer-events:none;color:inherit}
    .sprite{position:relative;width:100%;height:100%}
    img,canvas{display:block;position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated;user-select:none;-webkit-user-drag:none}
    canvas{inset:auto;left:-75%;top:-100%;width:250%;height:225%}
    img{object-fit:contain} [hidden]{display:none!important}
  `;
  override connectedCallback():void {super.connectedCallback();if(this.hasUpdated)void this.start();}
  protected override firstUpdated():void {void this.start();}
  protected override updated(changes:PropertyValues):void {
    if(changes.has('state')||changes.has('trigger'))void this.renderer?.setState(isOwlState(this.state)?this.state:'idle',{restart:changes.has('trigger')});
  }
  override disconnectedCallback():void {
    super.disconnectedCallback();this.generation++;clearTimeout(this.preloadTimer);clearTimeout(this.restartTimer);this.abort?.abort();this.renderer?.destroy();this.renderer=undefined;this.ready=false;
  }
  private async start():Promise<void> {
    const generation=++this.generation;this.abort?.abort();this.abort=new AbortController();
    this.renderer?.destroy();this.renderer=undefined;
    try {
      const {createOwlRenderer}=await import('./owl-renderer.js');
      if(generation!==this.generation||!this.isConnected)return;
      const renderer=await createOwlRenderer(this.art,this.effects,{signal:this.abort.signal,onUnavailable:()=>{this.ready=false;},onLost:this.onLost});
      if(generation!==this.generation||!this.isConnected){renderer.destroy();return;}
      this.renderer=renderer;await renderer.setState(isOwlState(this.state)?this.state:'idle');this.ready=true;this.startedAt=Date.now();
      // Fetch the flight artwork once the page has settled, so the first drag
      // already flies. The browser keeps it cached after that.
      this.preloadTimer=setTimeout(()=>this.preload(),6000);
    }catch(error){if((error as Error).name!=='AbortError')this.ready=false;}
  }
  /** The context was lost: the still image shows, and it starts again on fresh canvases. A
   * renderer that ran a minute or more counts as recovered, so a later loss gets three tries too. */
  private onLost=():void=>{
    this.ready=false;
    if(Date.now()-this.startedAt>60_000)this.restarts=0;
    if(this.restarts>=3)return;
    const wait=[1000,5000,30_000][this.restarts++]!;
    clearTimeout(this.restartTimer);
    this.restartTimer=setTimeout(()=>{this.canvases++;void this.updateComplete.then(()=>this.start());},wait);
  };
  /** He picked up the branch (true) or let go of it (false). */
  hold(on:boolean,travel=false):void {this.renderer?.hold(on,travel);}
  /** It can fly now (animated, motion allowed, flight artwork loaded). */
  canFly():boolean {return this.renderer?.canFly()??false;}
  /** Up in the air, past the takeoff and before the landing. */
  airborne():boolean {return this.renderer?.airborne()??false;}
  /** The branch moved this many CSS pixels while he carries it. */
  carry(dx:number,dy:number):void {this.renderer?.carry(dx,dy);}
  preload():void {this.renderer?.preload();}
  /** Its eyes and head on a point on screen (client pixels), or null. */
  lookAt(point:{x:number;y:number}|null):void {this.renderer?.lookAt(point);}
  /** One gesture; false when it isn't the moment. */
  gesture(kind:OwlGesture,force=false):boolean {return this.renderer?.gesture(kind,force)??false;}
  /** Its reply is appearing (true), or the words stopped (false). */
  talk(on:boolean):void {this.renderer?.talk(on);}
  override render(){
    return html`<div class="sprite" data-renderer=${this.ready?'animated':'static'} aria-hidden="true">
      <img src=${new URL('./owl-assets/original.webp',import.meta.url).href} alt="" draggable="false" ?hidden=${this.ready}>
      ${keyed(this.canvases,html`<canvas class="art" width="256" height="256" ?hidden=${!this.ready}></canvas>
      <canvas class="effects" width="256" height="256" ?hidden=${!this.ready}></canvas>`)}
    </div>`;
  }
}
declare global {interface HTMLElementTagNameMap {'mana-owl':ManaOwl}}
