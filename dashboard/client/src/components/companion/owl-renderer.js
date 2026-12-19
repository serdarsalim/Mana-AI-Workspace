// The owl's connected mesh rig. Perching needs only the original illustration;
// flight artwork loads on the first flight, or on preload(). No timers or UI
// live outside this renderer's lifecycle. Flying: setState('flying') plays a
// short flight; hold()/carry() fly it after the branch while he drags it.
import { vertexShader, fragmentShader } from './owl-shaders.js';

const urls = {
  original: new URL('./owl-assets/original.webp', import.meta.url).href,
  wing: new URL('./owl-assets/wing.webp', import.meta.url).href,
  underwing: new URL('./owl-assets/underwing.webp', import.meta.url).href,
  cleanbody: new URL('./owl-assets/cleanbody.webp', import.meta.url).href,
  branch: new URL('./owl-assets/branch.webp', import.meta.url).href,
  feet: new URL('./owl-assets/feet.webp', import.meta.url).href,
};
// The canvas reaches past the avatar's box so the owl can fly out of it: the
// box is the artwork's 1024 units at (512,570); the view adds 768 a side, 1024
// above and 256 below. mana-owl positions the canvas to match.
const VIEW = { x:-256, y:-454, w:2560, h:2304 };
// The feet atlas, measured once (left, top, right, bottom and the toes' middle,
// per foot): the first flight no longer scans its 1.5 million pixels on the
// main thread. A different atlas is measured as before.
const FEET = { w:2172, h:724, boxes:[[57,241,350,501,240.963],[375,241,666,501,483.491],[875,264,1065,450,970.406],[1104,264,1293,450,1198.094],[1465,233,1794,501,1685.281],[1817,233,2144,501,1922.273]] };
const durations = { idle:7.2, listening:6.4, curious:7.2, thinking:7.2, happy:6.8, surprised:4.8, sleepy:8, sleeping:9, waking:6.2, flying:8.6, proud:5.8, confused:5, sad:7.2 };
const stills = { idle:0, listening:2, curious:1.6, thinking:3, happy:2, surprised:.3, sleepy:1.9, sleeping:4, waking:4.5, flying:0, proud:1.8, confused:1.2, sad:1.8 };

function loadImage(url, signal) {
  return new Promise((resolve,reject) => {
    const img = new Image();
    const cleanup=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',abort);img.onload=null;img.onerror=null;};
    const abort=()=>{cleanup();img.src='';reject(new DOMException('Owl disconnected','AbortError'));};
    const timeout=setTimeout(()=>{cleanup();reject(new Error('Owl artwork unavailable'));},15000);
    img.onload=()=>{cleanup();resolve(img);};img.onerror=()=>{cleanup();reject(new Error('Owl artwork unavailable'));};
    if(signal?.aborted){abort();return;}signal?.addEventListener('abort',abort,{once:true});img.src=url;
  });
}

export async function createOwlRenderer(canvas,fx,options={}) {
  const assets={original:await loadImage(urls.original,options.signal)},fc=fx.getContext('2d');
  const gl=canvas.getContext('webgl',{alpha:true,antialias:false,premultipliedAlpha:true});
  if(!gl||!fc)throw new Error('Owl canvas unavailable');
  // The theme's ink for the Z's and the thinking dots, read at most once a
  // second: a style lookup every frame cost a style recalculation each time.
  let inkColor='',inkAt=-9;
  const ink=()=>{if(!inkColor||ambient-inkAt>1){inkColor=getComputedStyle(canvas).color;inkAt=ambient;}return inkColor;};
  let scene='idle',t=0,ambient=0,ready=false,disposed=false,visible=true,raf=0,last=0,request=0;
  // Which way a mood that leans to one side leans this time (confused, sad).
  let sceneSide=1;
  let program,count,textures={},u={},lastPose=null,transition=null,flightReady=false,flightPromise,air=null,held=false;
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const clamp=x=>Math.max(0,Math.min(1,x));
  const ease=x=>{x=clamp(x);return x*x*x*(x*(x*6-15)+10);};
  const env=(time,a,b,c,d)=>ease((time-a)/(b-a))*(1-ease((time-c)/(d-c)));
  const envelope=env;
  const pulse=(time,start,duration)=>{const p=(time-start)/duration;return p<0||p>1?0:Math.sin(p*Math.PI)**2;};
  const damp=(time,start,amplitude,speed,decay)=>{const p=time-start;return p<0?0:amplitude*Math.sin(p*speed)*Math.exp(-p*decay);};
  const settle=damp;
  const blink=(time,start,duration=.27)=>{const p=(time-start)/duration;if(p<0||p>1)return 0;return p<.42?ease(p/.42):1-ease((p-.42)/.58);};
  const both=(p,v)=>{p.expression[0]=Math.max(p.expression[0],v);p.expression[1]=Math.max(p.expression[1],v);};
  const mixArray=(a,b,f)=>a.map((v,i)=>v+(b[i]-v)*f);
  // One wingbeat, as an owl flaps seen head-on. The downstroke is the slow
  // power stroke (DOWN of the beat) with the hand spread wide. Every stroke
  // starts at the shoulder and travels out along the wing: the forearm follows
  // a beat later and the hand later still, so the tip trails above the wrist on
  // the way down and hangs below it on the way up, and the tip draws a figure
  // eight. On the upstroke the wing folds into an arch: the wrist leads up,
  // the hand hangs from it with its feathers closed and turned edge-on, and
  // at the top the hand flicks open again.
  const DOWN=.56,FORE_LAG=.05,HAND_LAG=.09;
  const warp=x=>{x=((x%1)+1)%1;return x<DOWN?.5*x/DOWN:.5+.5*(x-DOWN)/(1-DOWN);};
  const beat=x=>Math.cos(2*Math.PI*warp(x));
  const tuckIn=x=>{const u=warp(x),v=(u-.44)/.56;return v<=0||v>=1?0:Math.sin(Math.PI*v**.8)**2;};
function happyPose(time){
      const anticipate=envelope(time,.13,.43,.48,.75);
      const delight=envelope(time,.49,.94,2.6,4.3);
      const smile=envelope(time,.72,1.27,2.8,3.9);
      const chuckle=pulse(time,1.35,.48)+.65*pulse(time,1.95,.52);
      const body=8.5*anticipate-13.5*delight+5.0*chuckle+settle(time,3.45,4.1,8.0,2.1);
      const headFollow=10.5*envelope(time,.2,.51,.6,.87)-8.5*envelope(time,.59,1.08,2.7,4.44)+2.3*(pulse(time,1.43,.48)+.65*pulse(time,2.03,.52));
      const wingL=-18.0*envelope(time,.67,1.17,2.4,3.65)+settle(time,1.1,4.8,13,1.8);
      const wingR=-16.0*envelope(time,.78,1.3,2.53,3.85)+settle(time,1.22,4.3,12.5,1.9);
      const blink=pulse(time,.16,.19)*.52+pulse(time,5.21,.23)*.99+pulse(time,5.58,.21)*.94;
      return {
        torso:[1.7*envelope(time,.55,1.15,2.6,4.4),body,.010*anticipate+.018*delight+.004*chuckle,-.018*anticipate+.018*delight-.004*chuckle],
        head:[3.4*envelope(time,.65,1.25,2.55,4.6),headFollow,.003*delight,0],
        secondary:[wingL,wingR,7.5*pulse(time,1.14,.42)+settle(time,3.6,2.6,12,3),6.9*pulse(time,1.3,.45)+settle(time,3.73,2.2,12,3)],
        expression:[Math.min(1,smile+blink),Math.min(1,envelope(time,.79,1.36,2.88,4.0)+blink),0,0]
      };
    }
// [shoulder, elbow, wrist, fan spread, feather width, span, feather ripple, underside]
function wingPose(clock){
    const f=tuckIn(clock),u=warp(clock);
    const shoulder=.22+.82*beat(clock);
    const forearm=.22+.86*beat(clock-FORE_LAG)+.45*f;  // the wrist rises first...
    const hand=.20+.92*beat(clock-HAND_LAG)-.36*f;     // ...and the hand hangs from it
    return [shoulder,forearm-shoulder,hand-forearm,1.06-.58*f,1.03-.30*f,1-.22*f,.32+.30*f,.5+.45*Math.sin(2*Math.PI*(u+.1))];
  }
// time runs the takeoff and landing script; clock is the wingbeat; age is
// seconds in the air, for the slow hover sway.
function flightPose(time,clock=(time-.96)*2.2,age=time){
    const crouch=env(time,.1,.43,.52,.86),open=env(time,.38,.93,5.76,6.75);
    const rise=ease((time-.86)/1.18),descend=ease((time-4.15)/1.32);
    const airborne=env(time,.94,1.30,4.7,5.47),brake=ease((time-4.42)/.65),fold=ease((time-5.76)/.99);
    let wing=wingPose(clock);
    if(time<.96){
      const unfold=ease((time-.38)/.58);
      wing=mixArray([-1.14,-.65,.85,.48,.58,.20,.2,.12],wingPose(0),unfold);
      wing=mixArray(wing,wingPose(clock),ease((time-.86)/.10));
    }else{
      const flare=[.50,.04,-.14,1.15,1.02,1,.23,.94];
      wing=mixArray(wing,flare,brake);
      const absorb=pulse(time,5.47,.48);wing[0]-=.20*absorb;wing[2]+=.17*pulse(time,5.58,.52);
      wing=mixArray(wing,[-1.30,-.65,1.0,.40,.52,.18,.18,.1],fold);
    }
    // Each downstroke lifts the bird; it rides highest just after the stroke
    // and sinks through the upstroke. The neck soaks most of it up, so the head
    // stays almost level while the body bobs under it.
    const u=warp(clock),flutter=airborne*(1-brake);
    const heave=20*-Math.cos(2*Math.PI*(u-.06))*flutter;
    const impact=pulse(time,5.47,.4),rebound=damp(time,5.74,5.5,10.5,3.7);
    const body=10*crouch+12*impact+rebound;
    const head=5.5*env(time,.18,.50,.62,.9)+4*pulse(time,5.53,.4)+.6*heave;
    return {open,wing,clock,fold,brake,
      height:300*rise*(1-descend)+heave,
      drift:5*Math.sin(age*1.3)*airborne,
      // Feet hang loose and swing a moment behind the body.
      dangle:7*Math.sin(2*Math.PI*(u-.32))*flutter,
      rig:[body,-.025*crouch+.007*airborne+.010*Math.sin(2*Math.PI*u)*flutter-.026*impact,1.5*Math.sin(age*2)*airborne,head],
      tuck:16*env(time,1.05,1.6,4.1,4.9)};
  }
function leafResponse(time,energy=0){return [.009*Math.sin(time*1.5)+energy*Math.sin(time*11-.6),-.008*Math.sin(time*1.5-.7)-energy*.83*Math.sin(time*11-1.3),.010*Math.sin(time*1.5-1.3)+energy*.65*Math.sin(time*11-1.9),-.009*Math.sin(time*1.5-1.8)-energy*.75*Math.sin(time*11-2.5)];}
function perchedPose(time){
    const breathing=Math.sin(ambient*1.5),p={torso:[0,breathing*.65,breathing*.0013,breathing*.0019],head:[0,-Math.sin(ambient*1.5-.18)*.25,0,0],secondary:[0,0,0,0],expression:[0,0,0,0],gaze:[0,0,0,0],branch:[breathing*.35,0,0,0],leaves:leafResponse(ambient)};
    const q=scene==='idle'?time%7.2:time;
    if(scene==='idle'){
      p.gaze[0]=5*env(q,2.3,2.7,3.5,4.0)-3*env(q,4.6,4.9,5.3,5.7);
      p.head[0]=2*env(q,2.45,2.95,3.6,4.2);
      both(p,Math.max(blink(q,1.1),blink(q,5.9),blink(q,6.27,.23)));
      p.secondary[2]=3*pulse(q,3.15,.55);
    }
    if(scene==='listening'){
      const attention=env(q,.2,.85,4.9,6.1),nod=pulse(q,1.5,.75)+.6*pulse(q,3.7,.85);
      p.head=[7*attention,3*nod-3*attention,.008*attention,.032*attention];
      p.torso[0]=2.5*attention;p.torso[1]+=2*nod;p.torso[3]+=.006*attention;
      p.gaze=[6*attention,-2*attention,0,0];p.expression[0]=.09*attention;p.expression[1]=.07*attention;
      both(p,Math.max(blink(q,.95),blink(q,4.8)));
      p.secondary=[-2*attention,-3*attention,5*pulse(q,.55,.65),4*pulse(q,.70,.65)];
      p.branch[0]+=1.4*nod;p.leaves=leafResponse(ambient,.004*nod);
    }
    if(scene==='curious'){
      const l=env(q,.25,.85,2.0,2.7),r=env(q,2.7,3.3,5.2,6.1);
      p.gaze=[-11*l+10*r,-3*(l+r),.012*(l+r),0];
      p.head=[-9*env(q,.42,1.08,2.1,2.9)+9*env(q,2.9,3.6,5.25,6.3),-2*(l+r),.002,-.065*l+.070*r];
      p.torso[0]=-2*l+2*r;p.expression[1]=.18*l;p.expression[0]=.10*r;
      both(p,Math.max(blink(q,2.45),blink(q,6.35)));
      p.secondary=[-2*l,-3*r,6*pulse(q,.8,.6),6*pulse(q,3.3,.65)];
      p.branch[1]=2*(r-l);p.leaves=leafResponse(ambient,.005*(l+r));
    }
    if(scene==='thinking'){
      const focus=env(q,.3,.95,4.9,6.7),idea=env(q,4.75,5.15,5.45,5.85);
      p.gaze=[-9*focus,-8*focus,0,0];p.head=[-4*focus,-3*focus,.003*focus,-.037*focus];
      p.expression=[.30*focus*(1-idea),.16*focus*(1-idea),0,0];both(p,Math.max(blink(q,1.5,.38),blink(q,5.1,.23)));
      p.secondary=[-4*focus+2*pulse(q,2.55,.55),-1*focus,4*idea,5*idea];
      p.head[1]-=6*idea;p.torso[1]-=3*idea;p.branch[0]+=.7*focus;
    }
    if(scene==='happy'){
      const h=happyPose(q);p.torso=h.torso;p.head=h.head;p.secondary=h.secondary;p.expression=h.expression;p.expression[2]=1;
      p.branch[0]=2.6*pulse(q,.2,.7)+damp(q,.7,2.3,8,2.3)+damp(q,3.55,2.0,9,3);
      p.leaves=leafResponse(ambient,.012*env(q,.5,1.1,2.8,4.5));
    }
    if(scene==='surprised'){
      const flinch=env(q,.08,.20,.30,.72),alert=env(q,.12,.40,1.3,2.6);
      p.torso[1]+=-13*flinch+damp(q,.40,4.2,12,3.2);p.torso[3]+=.025*flinch;
      p.head=[damp(q,.26,4.0,19,3.7),-17*flinch+damp(q,.5,4,13,3.5),.014*alert,0];
      p.gaze=[0,-2*alert,.035*alert,0];p.secondary=[-9*flinch,-10*flinch,10*alert,9*alert];
      both(p,Math.max(blink(q,.035,.15)*.6,blink(q,1.85),blink(q,2.23,.23)));
      p.branch[0]=-3*flinch+damp(q,.27,9,13,3);p.leaves=leafResponse(ambient,.065*alert*Math.exp(-q));
    }
    if(scene==='sleepy'){
      const heavy=ease(q/1.1),cycle=q%5.6,nod=pulse(cycle,1.2,1.65),catchSelf=pulse(cycle,3.12,.5);
      const close=heavy*(.52+.18*nod+.07*Math.sin(ambient*.8));
      p.expression=[close,close+.035*heavy,0,0];both(p,blink(cycle,2.22,.7));
      p.head=[-2*heavy,9*heavy+9*nod-9*catchSelf,0,.025*heavy+.025*nod];
      p.torso[1]+=5*heavy+2*nod;p.torso[2]+=.005*heavy;p.torso[3]-=.009*heavy;
      p.secondary=[4*heavy,5*heavy,-2.8*heavy,-3.3*heavy];p.branch[0]+=2.5*heavy+1.2*nod;
      p.leaves=leafResponse(ambient,.006*catchSelf);
    }
    if(scene==='sleeping'){
      const asleep=ease(q/1.8),breath=Math.sin(ambient*1.27),twitch=pulse(q%11,7.1,.38);
      p.expression=[asleep,asleep,0,0];p.head=[-2*asleep,13*asleep-1.0*Math.sin(ambient*1.27-.35),0,.045*asleep];
      p.torso=[0,8*asleep+1.6*breath,.008*asleep+breath*.003,-.012*asleep+breath*.005];
      p.secondary=[5*asleep,6*asleep,-3*asleep+2.4*twitch,-3.5*asleep];
      p.branch[0]=3.8*asleep+.7*breath;p.leaves=leafResponse(ambient,.002);
    }
    if(scene==='waking'){
      const open=ease((q-.45)/1.25),stretch=env(q,1.05,1.85,2.5,3.5),shake=env(q,2.9,3.1,3.5,3.9);
      p.expression=[1-open,1-ease((q-.59)/1.25),0,0];both(p,Math.max(blink(q,2.7,.38),blink(q,4.85)));
      p.head=[damp(q,3.02,3.6,18,3.7),13*(1-open)-19*stretch,0,.045*(1-open)+.027*Math.sin(q*20)*shake];
      p.torso[1]+=8*(1-open)-10*stretch;p.torso[3]+=-.012*(1-open)+.030*stretch;p.torso[2]+=.008*stretch;
      p.secondary=[-14*env(q,1.2,1.9,2.4,3.5),-13*env(q,1.35,2.05,2.55,3.7),-3*(1-open)+7*stretch,-3.5*(1-open)+6*stretch];
      p.branch[0]=3*(1-open)+3*stretch+damp(q,3.0,3,9,3);p.leaves=leafResponse(ambient,.018*stretch);
    }
    if(scene==='proud'){
      // Proud: drawn up tall, chest out and chin up, eyes narrowed in a smile, ears high;
      // two pleased little puffs of the chest, then it settles. The smile's seam is curved past
      // the happy one (2.2), so the lower lids rise more than the upper ones fall: smiling eyes,
      // where the happy curve at this amount looks unimpressed.
      const up=env(q,.25,.85,3.7,5.0),dip=pulse(q,.02,.3),puff=pulse(q,1.35,.5)+.7*pulse(q,2.2,.5),smile=env(q,.55,1.05,3.5,4.6);
      p.torso[1]+=4*dip-14*up-2*puff;p.torso[2]+=.022*up+.006*puff;p.torso[3]+=.028*up-.006*dip;
      p.head[1]+=-7*up+1.5*puff;p.head[3]+=.02*sceneSide*up;p.gaze=[0,-3*up,0,0];
      p.expression=[.56*smile,.56*smile,smile>.01?2.2:0,0];both(p,blink(q,5.05));
      p.secondary=[-4*up,-4*up,9*up+2*puff,9*up+2*puff];
      p.branch[0]+=2.4*dip+damp(q,.3,2.2,10,3)+damp(q,4.3,1.4,9,3);p.leaves=leafResponse(ambient,.006*up);
    }
    if(scene==='confused'){
      // Confused: a head-cock one way, a blink, then the other way, eyes up as if the answer
      // were somewhere above, the eye on the low side narrowed, the ear on the high side up,
      // the beak a little open.
      const s=sceneSide,a=env(q,.2,.65,1.5,1.95),b=env(q,1.95,2.45,3.45,3.95),open=env(q,.45,.9,3.4,3.9);
      p.head[3]+=s*(.15*a-.15*b);p.head[0]+=s*(6*a-6*b);p.head[1]-=2*(a+b);p.torso[0]+=s*(1.5*a-1.5*b);
      p.gaze=[-s*(3*a-3*b),-6*(a+b),0,0];
      p.expression[s>0?1:0]=.36*a;p.expression[s>0?0:1]=.36*b;p.expression[3]=.24*open;
      both(p,Math.max(blink(q,1.95,.24),blink(q,4.35)));
      p.secondary=[0,0,s>0?7*a-2*b:7*b-2*a,s>0?7*b-2*a:7*a-2*b];
      p.branch[1]=s*1.2*(a-b);p.leaves=leafResponse(ambient,.004*(a+b));
    }
    if(scene==='sad'){
      // Sad: head and eyes down, eyes half shut, ears and wings drooping; a slow sigh (in,
      // then a long breath out through the beak that sinks it lower), and a slow blink. The
      // eyes are a little larger and lower in their lids than sleepy's, so it reads as downcast.
      const low=env(q,.2,1.3,5.6,6.9),inhale=env(q,2.0,2.75,2.85,4.3),slump=env(q,3.2,4.0,4.6,5.7),breath=env(q,2.95,3.3,3.9,4.5);
      p.torso[1]+=6*low-5*inhale+3*slump;p.torso[2]+=.005*inhale;p.torso[3]+=-.012*low+.016*inhale-.006*slump;
      p.head[0]+=2*sceneSide*low;p.head[1]+=11*low-3*inhale+3*slump;p.head[3]+=.035*sceneSide*low;p.gaze=[-2*sceneSide*low,10*low,.08*low,0];
      const lid=.34*low+.12*slump;p.expression=[lid,lid,0,.18*breath*low];both(p,blink(q,5.0,.7));
      p.secondary=[6*low+2*slump,6*low+2*slump,-6*low,-6*low];
      p.branch[0]+=2*low+damp(q,3.4,1.2,8,2.5);p.leaves=leafResponse(ambient,.002);
    }
    return p;
  }
function buildLayers(){
      const make=()=>{const c=document.createElement('canvas');c.width=c.height=1024;return c;};
      const body=make(),bc=body.getContext('2d');bc.imageSmoothingEnabled=false;
      // The new torso contains no folded wings or branch fragments.
      bc.drawImage(assets.cleanbody,0,610,1254,515,129,486,765,334);
      const head=make(),hc=head.getContext('2d');hc.imageSmoothingEnabled=false;
      hc.beginPath();
      const contour=[[0,0],[1024,0],[1024,428],[842,428],[820,445],[790,458],[750,473],[690,484],[615,490],[512,492],[410,490],[335,484],[275,473],[235,460],[210,445],[180,428],[0,428]];
      contour.forEach((p,i)=>i?hc.lineTo(...p):hc.moveTo(...p));hc.closePath();hc.clip();hc.drawImage(assets.original,0,0);
      bc.drawImage(head,0,0);
      // Remove the baked perching toes; the animated feet are separate attachments.
      bc.save();bc.globalCompositeOperation='destination-in';bc.beginPath();
      const belly=[[0,0],[1024,0],[1024,675],[685,675],[650,710],[600,730],[550,741],[512,744],[475,741],[425,730],[375,710],[340,675],[0,675]];
      belly.forEach((p,i)=>i?bc.lineTo(...p):bc.moveTo(...p));bc.closePath();bc.fill();bc.restore();
      const feet=assets.feet,boxes=feet.naturalWidth===FEET.w&&feet.naturalHeight===FEET.h?FEET.boxes:measureFeet(feet);
      const footPoses=[];
      for(let cell=0;cell<3;cell++){
        const c=make(),fc=c.getContext('2d');fc.imageSmoothingEnabled=false;
        for(let side=0;side<2;side++){
          const [left,top,right,bottom,anchor]=boxes[cell*2+side],scale=.34,cx=side===0?400:624;
          fc.drawImage(feet,left,top,right-left+1,bottom-top+1,cx+(left-anchor)*scale,718,(right-left+1)*scale,(bottom-top+1)*scale);
        }
        footPoses.push(c);
      }
      const restingFeet=make(),rf=restingFeet.getContext('2d');rf.save();rf.beginPath();
      const toes=[[346,730],[463,730],[463,785],[448,794],[430,793],[425,803],[403,803],[393,793],[366,794],[350,781]];
      for(const side of [1,-1]){toes.forEach(([x,y],i)=>{const px=side===1?x:1024-x;i?rf.lineTo(px,y):rf.moveTo(px,y);});rf.closePath();}
      rf.clip();rf.drawImage(assets.original,0,0);rf.restore();footPoses.push(restingFeet);
      const branch=make(),b=branch.getContext('2d');b.imageSmoothingEnabled=false;
      // Original leaves and exposed wood are retained; only the hidden central span uses the clean plate.
      b.drawImage(assets.original,0,0);
      b.clearRect(170,0,685,640);
      b.save();b.beginPath();b.moveTo(170,600);b.lineTo(855,600);b.lineTo(855,650);b.lineTo(815,703);b.lineTo(736,744);b.lineTo(735,870);b.lineTo(285,870);b.lineTo(285,740);b.lineTo(205,695);b.lineTo(170,645);b.closePath();b.clip();b.clearRect(0,0,1024,1024);b.drawImage(assets.branch,0,0,1024,1024);b.restore();
      const foldedWings=make(),fw=foldedWings.getContext('2d');
      fw.save();fw.beginPath();
      const outline=[[178,490],[226,472],[288,475],[328,505],[333,588],[315,659],[283,716],[220,699],[184,650],[170,567]];
      for(const side of [1,-1]){outline.forEach(([x,y],i)=>{const px=side===1?x:1024-x;i?fw.lineTo(px,y):fw.moveTo(px,y);});fw.closePath();}
      fw.clip();fw.drawImage(assets.original,0,0);fw.restore();
      return {body,head,branch,footPoses,foldedWings};
    }
// Each foot's box in an unfamiliar atlas, and where its toes meet the branch.
function measureFeet(img){
      const atlas=document.createElement('canvas');atlas.width=img.naturalWidth;atlas.height=img.naturalHeight;
      const ac=atlas.getContext('2d');ac.drawImage(img,0,0);const data=ac.getImageData(0,0,atlas.width,atlas.height).data,boxes=[];
      for(let cell=0;cell<3;cell++)for(let side=0;side<2;side++){
        const x0=Math.floor((cell+side*.5)*atlas.width/3),x1=Math.floor((cell+(side+1)*.5)*atlas.width/3);
        let left=x1,right=x0,top=atlas.height,bottom=0;
        for(let y=0;y<atlas.height;y++)for(let x=x0;x<x1;x++){const i=(y*atlas.width+x)*4;if(data[i+3]>128){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}}
        let total=0,points=0;
        for(let y=top;y<Math.min(top+22,bottom);y++)for(let x=left;x<=right;x++){if(data[(y*atlas.width+x)*4+3]>160){total+=x;points++;}}
        boxes.push([left,top,right,bottom,points?total/points:(left+right)/2]);
      }
      return boxes;
    }
function compile(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;}
function texture(element){const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,element);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return {tex,width:element.width||element.naturalWidth,height:element.height||element.naturalHeight};}
function eyeMask(){const c=document.createElement('canvas');c.width=c.height=1024;const m=c.getContext('2d');m.fillStyle='#fff';const paths=[[[337,241],[396,241],[426,255],[446,281],[458,315],[458,382],[444,414],[420,442],[389,458],[337,458],[307,442],[286,416],[272,381],[272,315],[286,281],[309,255]],[[622,241],[678,241],[707,258],[727,285],[740,319],[740,381],[725,415],[703,440],[672,458],[621,458],[591,441],[570,415],[556,381],[556,318],[571,283],[594,258]]];paths.forEach(points=>{m.beginPath();points.forEach((p,i)=>i?m.lineTo(...p):m.moveTo(...p));m.closePath();m.fill();});return c;}
function layer(asset,mode,offset,rig,wing,opacity,tuck=0){if(opacity<.001)return;const a=textures[asset];gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,a.tex);gl.uniform2f(u.uSize,a.width,a.height);gl.uniform2fv(u.uOffset,offset);gl.uniform4fv(u.uRig,rig);gl.uniform4fv(u.uWing,wing);gl.uniform1f(u.uOpacity,opacity);gl.uniform1f(u.uTuck,tuck);gl.uniform1i(u.uMode,mode);gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,0);}
function drawGlyphZ(x,y,size,alpha){fc.save();fc.globalAlpha=alpha;fc.fillStyle=ink();['11111','00010','00100','01000','11111'].forEach((row,j)=>[...row].forEach((v,i)=>{if(v==='1')fc.fillRect(Math.round(x+i*size),Math.round(y+j*size),size,size);}));fc.restore();}
// Pixel glyphs drawn on whole device pixels, centred on a point of the artwork.
const HEART={rows:['.##.##.','#+o#oo#','#ooooo#','.#ooo#.','..#o#..','...#...'],colors:{'#':'#9e1b32',o:'#ef4a5d','+':'#ffd0d6'}};
const STAR={rows:['..#..','.#o#.','#ooo#','.#o#.','..#..'],colors:{'#':'#b86e00',o:'#ffd23f'}};
function drawGlyph(glyph,x,y,cell,alpha){
    if(alpha<.01)return;const s=fx.width/VIEW.w,c=Math.max(1,Math.round(cell*s)),w=glyph.rows[0].length,h=glyph.rows.length;
    const ox=Math.round((x+512-VIEW.x)*s-w*c/2),oy=Math.round((y+570-VIEW.y)*s-h*c/2);
    fc.save();fc.setTransform(1,0,0,1,0,0);fc.globalAlpha=alpha;
    glyph.rows.forEach((row,j)=>{for(let i=0;i<w;i++){const color=glyph.colors[row[i]];if(color){fc.fillStyle=color;fc.fillRect(ox+i*c,oy+j*c,c,c);}}});
    fc.restore();
  }
function effects(){
    const s=fx.width/VIEW.w;fc.setTransform(1,0,0,1,0,0);fc.clearRect(0,0,fx.width,fx.height);fc.setTransform(s,0,0,s,(512-VIEW.x)*s,(570-VIEW.y)*s);
    if(scene==='sleeping'){const fade=ease((t-1)/1.5);for(let i=0;i<3;i++){const q=(ambient*.18+i/3)%1;drawGlyphZ(838+q*72,310-q*160,4+Math.floor(q*3),Math.sin(q*Math.PI)*fade*.75);}}
    if(scene==='thinking'){const fade=env(t,.45,1,4.5,5.6);fc.fillStyle=ink();for(let i=0;i<3;i++){fc.globalAlpha=fade*(.25+.65*(.5+.5*Math.sin(ambient*2.8-i*.9)));fc.fillRect(842+i*29,160,12,12);}fc.globalAlpha=1;}
    // Hearts float up while he pets it.
    for(const h of hearts){const q=h.age/h.life;drawGlyph(HEART,h.x+14*Math.sin(h.sway+h.age*4.5),h.y-190*ease(q),9,Math.min(1,h.age/.12)*(1-ease((q-.55)/.45)));}
    // Stars circle its head while it's dizzy, the far side of the circle smaller.
    if(act?.kind==='dizzy'&&!air){const e=env(act.t,0,.3,2.0,2.6);for(let i=0;i<3;i++){const a=act.t*4.2+i*2.094,front=Math.sin(a)>0;drawGlyph(STAR,512+150*Math.cos(a),95+28*Math.sin(a),front?10:7,e*(front?1:.7));}}
  }
function blendPose(a,b,f){const out={};Object.keys(b).forEach(k=>out[k]=b[k].map((v,i)=>a[k][i]+(v-a[k][i])*f));return out;}
function draw(){
    if(!ready)return;const zero=[0,0,0,0];gl.clear(gl.COLOR_BUFFER_BIT);gl.uniform3f(u.uBank,0,0,0);
    if(!air){
      let p=perchedPose(t);if(transition){p=blendPose(transition.from,p,ease(transition.age/.38));if(transition.age>=.38)transition=null;}lastPose=p;p=attend(p);
      if(cut){p=blendPose(cut.from,p,ease(cut.age/.25));if(cut.age>=.25)cut=null;}seen=p;
      ['torso','head','secondary','branch','leaves','expression','gaze'].forEach(k=>gl.uniform4fv(u['u'+k[0].toUpperCase()+k.slice(1)],p[k]));
      layer('original',5,[512,570],zero,zero,1);
    }else{
      const ft=air.time,p=flightPose(ft,air.clock,air.age),load=13*env(ft,.1,.43,.56,.87),release=-damp(ft,.86,23,10,2.1),impact=18*pulse(ft,5.44,.44),landing=damp(ft,5.55,17,11.5,2.9),bend=load+release+impact+landing;
      // Leaves also shake while he swings the branch around.
      const leafEnergy=Math.min(.12,.075*Math.exp(-Math.max(0,ft-.86)*1.5)*ease((ft-.7)/.15)+.10*env(ft,5.4,5.6,5.75,6.6)+Math.min(.05,Math.hypot(air.bv.x,air.bv.y)*.00002));
      gl.uniform4fv(u.uBranch,[bend,2.4*Math.sin(ft*8)*env(ft,.8,1.1,1.3,2.0),0,0]);gl.uniform4fv(u.uLeaves,leafResponse(ambient,leafEnergy));
      const lx=air.lag.x*air.lagWeight,ly=air.lag.y*air.lagWeight;
      const grounded=1-env(ft,.88,1.25,4.85,5.46),offset=[512+p.drift+lx,570-p.height+ly+bend*grounded];
      // In the air it keeps its eyes on the branch, and blinks now and then.
      const gx=-(p.drift+lx),gy=p.height-ly,dist=Math.hypot(gx,gy)||1,look=Math.min(1,dist/250)*7*env(ft,1.0,1.4,5.1,5.5),shut=blink(air.age%3.7,2.9,.17);
      gl.uniform4fv(u.uGaze,[gx/dist*look,gy/dist*look,0,0]);gl.uniform4fv(u.uExpression,[shut,shut,0,0]);
      gl.uniform3f(u.uBank,air.bank,offset[0]+512,offset[1]+560);
      if(p.open<.12&&p.height<.1&&air.branch>.99){layer('original',0,[512,570],p.rig,zero,1);}
      else{
        layer('branch',1,[512,570],zero,zero,air.branch);
        const aloft=env(ft,1.05,1.50,4.05,4.65),grip=ease((ft-5.25)/.4);let fa=0,fb=1,mix=ease((ft-1.07)/.45);
        if(ft>=1.52&&ft<4.05){fa=fb=1;mix=0;}if(ft>=4.05&&ft<5.25){fa=1;fb=2;mix=ease((ft-4.05)/.5);}if(ft>=5.25){fa=2;fb=1;mix=grip;}
        const settle=ease((ft-6.0)/.65);if(ft>=6.0){fa=1;fb=3;mix=settle;}
        gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,textures['foot'+fb].tex);gl.activeTexture(gl.TEXTURE0);gl.uniform1f(u.uFootMix,mix);gl.uniform4fv(u.uFoot,[1-.08*aloft,1-.4*aloft+.02*grip*(1-settle),10*aloft,-18*aloft-4*grip*(1-settle)+p.dangle]);layer('foot'+fa,4,offset,zero,zero,1);
        layer('body',2,offset,p.rig,zero,1,p.tuck);
        const shoulder=(x,y)=>{const h=1-ease((y-415)/110);return [offset[0]+x+p.rig[2],offset[1]+y+p.rig[0]+(y-724)*p.rig[1]+p.rig[3]*h];};
        for(const side of [1,-1]){
          const w=p.wing.slice();w[1]+=side*.012*Math.sin(p.clock*Math.PI*2)*p.open;
          const wingOpacity=1-ease((p.fold-.25)/.55);
          gl.uniform4fv(u.uWingShape,[Math.max(.28,w[4]),w[5],w[6]*(1-.5*p.brake),clamp(w[7])]);
          gl.uniform4fv(u.uWingPhase,[p.clock*Math.PI*2+side*.035,0,0,0]);
          const rays=[-.34,-.005,.16,.365,.605,.87,1.15,1.55];
          for(let i=0;i<rays.length-1;i++){
            gl.uniform4fv(u.uFeather,[rays[i],rays[i+1],(rays[i]+rays[i+1])/2,i]);
            layer('wing',6,shoulder(side===1?340:684,540),[side,0,0,0],w.slice(0,4),wingOpacity);
          }
          layer('wing',3,shoulder(side===1?340:684,540),[side,0,0,0],w.slice(0,4),wingOpacity);
        }
        layer('foldedWings',2,offset,p.rig,zero,1-p.open,p.tuck);
        layer('head',2,offset,p.rig,zero,1,p.tuck);
      }

    }
    effects();
  }

  function resize(){
    const w=Math.min(1280,Math.max(320,Math.ceil(canvas.getBoundingClientRect().width*(devicePixelRatio||1)))),h=Math.round(w*VIEW.h/VIEW.w);
    if(canvas.width!==w||canvas.height!==h){canvas.width=fx.width=w;canvas.height=fx.height=h;}
    gl.viewport(0,0,w,h);
    gl.uniform4fv(u.uCamera,[VIEW.x,VIEW.y,VIEW.w,VIEW.h]);
    draw();
  }
  function stop(){if(raf)cancelAnimationFrame(raf);raf=0;last=0;}
  function schedule(){if(!disposed&&!raf&&visible&&!document.hidden&&!motion.matches)raf=requestAnimationFrame(frame);}
  function frame(now){
    raf=0;if(disposed||!visible||document.hidden||motion.matches)return;
    const fps=!air&&!att.target&&!act&&!hearts.length&&att.w<.01&&!talking.on&&talking.v<.01&&['idle','sleepy','sleeping'].includes(scene)?30:60;
    if(last&&now-last<1000/fps-.5){schedule();return;}
    const dt=last?Math.min((now-last)/1000,.1):0;last=now;ambient+=dt;
    if(air){stepAir(dt);stepHearts(dt);draw();schedule();return;}
    stepAttention(dt);
    t+=dt;
    if(transition)transition.age+=dt;
    if(cut)cut.age+=dt;
    if(t>=durations[scene]){
      if(['happy','surprised','waking','proud','confused','sad'].includes(scene)){void setState('idle');return;}
      if(!['idle','sleepy','sleeping'].includes(scene))t%=durations[scene];
    }
    draw();schedule();
  }
  async function ensureFlight(){
    if(flightReady)return;
    if(!flightPromise)flightPromise=(async()=>{
      const names=Object.keys(urls).filter(name=>name!=='original');
      const images=await Promise.all(names.map(name=>loadImage(urls[name],options.signal)));
      if(disposed)return;
      names.forEach((name,i)=>assets[name]=images[i]);
      const layers=buildLayers();
      for(const name of ['body','head','branch','foldedWings'])textures[name]=texture(layers[name]);
      textures.wing=texture(assets.wing);layers.footPoses.forEach((c,i)=>textures['foot'+i]=texture(c));
      gl.activeTexture(gl.TEXTURE3);texture(assets.underwing);gl.activeTexture(gl.TEXTURE0);flightReady=true;
    })().catch(error=>{flightPromise=null;throw error;});
    return flightPromise;
  }
  async function setState(next,{restart=false}={}){
    if(disposed||!Object.hasOwn(durations,next))return;
    // A flight finishes first; whatever was asked for meanwhile follows the landing.
    if(air){if(next!=='flying')air.then=next;return;}
    const token=++request;
    if(next===scene&&!restart)return;
    if(next==='flying'){
      if(motion.matches)return;
      try{await ensureFlight();}catch(error){if(!disposed&&error.name!=='AbortError')options.onUnavailable?.();return;}
      if(!disposed&&token===request&&!air)startAir(false);
      return;
    }
    if(disposed||token!==request)return;
    transition=!motion.matches&&lastPose?{from:lastPose,age:0}:null;
    if(next!==scene)sceneSide=Math.random()<.5?-1:1;
    scene=next;t=motion.matches?stills[next]:0;last=0;resize();schedule();
  }

  // ── Attention ──
  // On top of whatever it's doing: its eyes and head on a point he shows it
  // (his cursor), and one-off gestures. The eyes lead and the head follows a
  // moment later. How much it attends depends on the state: fully when idle
  // or listening, a little when thinking or sleepy, not at all asleep.
  const ATTEND={idle:1,listening:1,curious:.6,thinking:.35,happy:.7,surprised:0,sleepy:.35,sleeping:0,waking:.4,flying:0,proud:.6,confused:.5,sad:.4};
  // Seconds each gesture lasts. Petting lasts as long as he keeps stroking:
  // each stroke holds it PET_HOLD longer, then it lets go and shakes out.
  const GESTURES={tilt:1.7,ruffle:1.1,squint:1.4,hop:1.2,nod:1.3,pet:1.7,dizzy:2.6,preen:2.6,look:2.8,shift:1.8,stretch:2.4,yawn:2.6};
  const PET_HOLD=.7,HEART_GAP=.45;
  const att={target:null,gx:0,gy:0,gvx:0,gvy:0,hx:0,hy:0,hvx:0,hvy:0,w:0,wv:0};
  let act=null;
  // The pose last drawn, and a short blend from it when a gesture cuts in over another.
  let seen=null,cut=null;
  const hearts=[];
  function heart(){if(hearts.length<6)hearts.push({age:0,life:1.4,x:512+(Math.random()-.5)*180,y:120,sway:Math.random()*6.3});}
  // While its reply appears, the beak opens and closes in syllables and the
  // head dips with each one; the beak shuts whenever the words stop.
  const talking={on:false,t:0,len:0,next:0,amp:0,v:0,vv:0,w:0,wv:0};
  function spring(x,v,to,w,z,dt){v+=(w*w*(to-x)-2*z*w*v)*dt;return [x+v*dt,v];}
  function stepTalk(h){
    const k=talking;
    if(k.on){k.t+=h;if(k.t>=k.next){k.t=0;k.len=.14+Math.random()*.12;k.next=k.len+(Math.random()<.2?.14:.03);k.amp=.4+Math.random()*.55;}}
    const target=k.on&&k.t<k.len?k.amp*Math.sin(Math.PI*k.t/k.len):0;
    [k.v,k.vv]=spring(k.v,k.vv,target,34,.8,h);[k.w,k.wv]=spring(k.w,k.wv,k.on?1:0,6,1,h);
  }
  function stepAttention(dt){
    const a=att;let tx=0,ty=0,hx=0,hy=0;
    if(a.target){
      const d=Math.hypot(a.target.x,a.target.y)||1,ux=a.target.x/d,uy=a.target.y/d,eyes=Math.min(1,d/600),head=Math.min(1,d/900);
      tx=ux*10*eyes;ty=uy*7*eyes;hx=ux*head;hy=uy*head;
    }
    for(let left=dt;left>1e-6;left-=1/60){
      const h=Math.min(1/60,left);
      [a.gx,a.gvx]=spring(a.gx,a.gvx,tx,22,.9,h);[a.gy,a.gvy]=spring(a.gy,a.gvy,ty,22,.9,h);
      [a.hx,a.hvx]=spring(a.hx,a.hvx,hx,8,.8,h);[a.hy,a.hvy]=spring(a.hy,a.hvy,hy,8,.8,h);
      [a.w,a.wv]=spring(a.w,a.wv,a.target?1:0,9,1,h);
      stepTalk(h);
    }
    if(act){act.t+=dt;if(act.t>=(act.end??GESTURES[act.kind]))act=null;}
    stepHearts(dt);
  }
  function stepHearts(dt){for(let i=hearts.length-1;i>=0;i--)if((hearts[i].age+=dt)>=hearts[i].life)hearts.splice(i,1);}
  function attend(base){
    const s=ATTEND[scene]??0;if(!s)return base;
    const p={};for(const k of Object.keys(base))p[k]=base[k].slice();
    const a=att,w=Math.max(0,Math.min(1,a.w))*s;
    if(w>.001){
      p.gaze[0]+=(a.gx-p.gaze[0])*w;p.gaze[1]+=(a.gy-p.gaze[1])*w;
      p.head[0]+=5*a.hx*w;p.head[1]+=2.5*a.hy*w;p.head[3]+=.045*a.hx*w;p.torso[0]+=1.2*a.hx*w;
    }
    if(talking.w>.002||talking.v>.002){
      // Talking: the beak, a dip of the head on each syllable, a slow sway across a phrase.
      const v=Math.max(0,talking.v)*s,tw=clamp(talking.w)*s;
      p.expression[3]=Math.max(p.expression[3],v);p.head[1]+=5*v;p.torso[1]+=1.5*v;
      p.head[3]+=.018*Math.sin(ambient*1.9)*tw;p.head[0]+=1.5*Math.sin(ambient*1.3+.4)*tw;
    }
    if(act){
      const q=act.t;
      if(act.kind==='tilt'){
        // The owl head-cock: a tilt to one side, ears up, a blink on the way back.
        const e=env(q,0,.3,1.2,1.7)*s;p.head[3]+=act.side*.17*e;p.head[0]+=act.side*5*e;p.head[1]-=2*e;p.secondary[2]+=3*e;p.secondary[3]+=3*e;both(p,blink(q,1.3)*s);
      }
      if(act.kind==='ruffle'){
        // Shakes its feathers out: puffs up, shivers, ears and wings flick, eyes shut tight.
        const e=env(q,.04,.14,.55,.95)*s,shiver=Math.sin(q*30);
        p.torso[0]+=3*shiver*e;p.torso[2]+=.022*e;p.torso[3]+=.012*e;p.head[3]+=.045*Math.sin(q*30-.6)*e;p.head[0]+=2*shiver*e;
        p.secondary[0]-=7*e;p.secondary[1]-=7*e;p.secondary[2]+=9*e;p.secondary[3]+=9*e;
        p.branch[0]+=damp(q,.12,2.2,12,4)*s;p.leaves=leafResponse(ambient,.02*e);both(p,Math.min(1,1.4*e));
      }
      if(act.kind==='hop'){
        // A happy little bounce: it crouches, springs up tall with its ears up
        // and eyes wide, and the branch bobs as it settles.
        const crouch=pulse(q,0,.28),up=pulse(q,.2,.42),e=env(q,0,.15,.8,1.2)*s;
        p.torso[1]+=(10*crouch-24*up)*s+damp(q,.62,5,13,4)*s;p.torso[3]+=(-.018*crouch+.03*up)*s;p.torso[2]+=.008*crouch*s;
        p.head[1]+=(5*crouch-6*up)*s;p.secondary[2]+=8*e;p.secondary[3]+=8*e;p.secondary[0]-=4*up*s;p.secondary[1]-=4*up*s;
        p.gaze[2]+=.04*e;p.branch[0]+=(4*crouch+damp(q,.6,3.2,12,3.5))*s;p.leaves=leafResponse(ambient,.012*up*s);
      }
      if(act.kind==='nod'){
        // Two quick nods hello, the second smaller, ears up and a blink between.
        const n=pulse(q,.08,.32)+.6*pulse(q,.42,.3),e=env(q,0,.15,.9,1.3)*s;
        p.head[1]+=20*n*s;p.head[3]+=act.side*.03*n*s;p.torso[1]+=5*n*s;p.secondary[2]+=5*e;p.secondary[3]+=5*e;both(p,blink(q,.36,.2)*s);
        p.branch[0]+=1.2*n*s;
      }
      if(act.kind==='squint'){
        // A happy squint: eyes curve shut into a smile, ears perk, a little lift.
        const e=env(q,.05,.3,.95,1.4)*s;p.expression[0]=Math.max(p.expression[0],e);p.expression[1]=Math.max(p.expression[1],e);
        if(e>.01)p.expression[2]=1;p.head[1]-=2.5*e;p.torso[1]-=2*e;p.secondary[2]+=4*e;p.secondary[3]+=4*e;
      }
      if(act.kind==='pet'){
        // Petted: eyes shut in a smile, ears down, it leans into his hand;
        // when he stops it lets go and gives a contented shake.
        const e=env(q,0,.25,act.hold,act.hold+.35)*s,tail=q-act.hold-.3,shake=tail>0?Math.sin(tail*32)*env(tail,0,.08,.35,.65):0;
        p.expression[0]=Math.max(p.expression[0],e);p.expression[1]=Math.max(p.expression[1],e);if(e>.01)p.expression[2]=1;
        p.head[3]+=act.side*.07*e;p.head[0]+=act.side*3*e;p.head[1]-=2*e;p.torso[0]+=act.side*1.2*e;p.torso[1]-=1.5*e;
        p.secondary[2]-=4*e;p.secondary[3]-=4*e;
        p.torso[0]+=2.5*shake*s;p.head[0]+=1.5*shake*s;p.secondary[2]+=5*Math.abs(shake)*s;p.secondary[3]+=5*Math.abs(shake)*s;
      }
      if(act.kind==='dizzy'){
        // Shaken about: its head circles, it sways, eyes half shut and out of step.
        const e=env(q,0,.3,2.0,2.6)*s,a=q*Math.PI*2*1.4;
        p.head[0]+=16*Math.sin(a)*e;p.head[1]+=8*Math.cos(a)*e;p.head[3]+=.09*Math.sin(a+.6)*e;
        p.torso[0]+=6*Math.sin(a-.7)*e;p.torso[3]+=.008*Math.cos(a)*e;p.branch[0]+=2*Math.sin(a)*e;
        p.expression[0]=Math.max(p.expression[0],(.45+.2*Math.sin(q*7))*e);p.expression[1]=Math.max(p.expression[1],(.3+.25*Math.cos(q*5))*e);
        p.gaze[0]+=4*Math.cos(a*1.3)*e;p.gaze[1]+=3*Math.sin(a*1.3)*e;
      }
      // Idle fidgets, at most one every minute or two.
      if(act.kind==='preen'){
        // Preening: head turned down into the feathers of one wing, nibbling at them.
        const e=env(q,.1,.6,1.9,2.5)*s,nib=env(q,.6,.8,1.7,1.9)*Math.max(0,Math.sin(q*24));
        p.head[0]+=act.side*14*e;p.head[1]+=12*e+2*nib*s;p.head[3]+=act.side*.16*e;p.torso[0]+=act.side*2*e;
        p.gaze[0]+=act.side*6*e;p.gaze[1]+=6*e;
        p.expression[0]=Math.max(p.expression[0],.55*e);p.expression[1]=Math.max(p.expression[1],.55*e);p.expression[3]=Math.max(p.expression[3],.45*nib*s);
        if(act.side<0)p.secondary[0]-=6*e;else p.secondary[1]-=6*e;
      }
      if(act.kind==='look'){
        // Looking around: a long look one way, a blink, a long look the other, then back.
        const a=env(q,.15,.55,1.05,1.35),b=env(q,1.35,1.75,2.3,2.75),d=act.side*s;
        p.gaze[0]+=d*(-11*a+11*b);p.gaze[1]-=2*(a+b)*s;p.head[0]+=d*(-7*a+7*b);p.head[3]+=d*(-.05*a+.05*b);p.torso[0]+=d*(-1.5*a+1.5*b);
        both(p,blink(q,1.3,.22)*s);
      }
      if(act.kind==='shift'){
        // Shifting its feet: weight onto one foot with a little bob, then back.
        const a=env(q,.05,.35,.75,1.05),b=env(q,.8,1.05,1.35,1.75),bob=pulse(q,.25,.3)+pulse(q,1.0,.3);
        p.torso[0]+=act.side*(5*a-3*b)*s;p.torso[1]+=2.5*bob*s;p.torso[3]+=.004*(a+b)*s;p.head[0]+=act.side*(2*a-b)*s;
        p.branch[0]+=1.6*bob*s;p.branch[1]+=act.side*1.5*(a-b)*s;p.leaves=leafResponse(ambient,.006*(a+b)*s);
      }
      if(act.kind==='stretch'){
        // A stretch: drawn up tall, wings eased out, eyes shut, then it settles with a shake.
        const e=env(q,.1,.75,1.35,1.85)*s,shake=env(q,1.8,1.9,2.1,2.35)*Math.sin(q*30)*s;
        p.torso[1]-=12*e;p.torso[3]+=.03*e;p.torso[2]+=.008*e;p.head[1]-=7*e;
        p.secondary[0]+=9*e;p.secondary[1]+=9*e;p.secondary[2]+=8*e;p.secondary[3]+=8*e;
        p.expression[0]=Math.max(p.expression[0],.85*e);p.expression[1]=Math.max(p.expression[1],.85*e);
        p.torso[0]+=2.5*shake;p.head[0]+=1.5*shake;p.branch[0]+=-2*e+damp(q,1.8,1.8,12,4)*s;
      }
      if(act.kind==='yawn'){
        // A yawn: head back, beak wide with the tongue showing, eyes squeezed shut, then a slow blink.
        // Drowsy at night it yawns in full, even though its other gestures are muted.
        const y=scene==='sleepy'?Math.max(s,.9):s,e=env(q,.15,.8,1.5,2.1)*y;
        p.expression[3]=Math.max(p.expression[3],e);p.expression[0]=Math.max(p.expression[0],.9*e);p.expression[1]=Math.max(p.expression[1],.9*e);
        p.head[1]-=7*e;p.head[3]+=act.side*.03*e;p.torso[1]-=3*e;p.torso[3]+=.01*e;p.secondary[2]+=5*e;p.secondary[3]+=5*e;
        both(p,blink(q,2.2,.35)*y);
      }
    }
    return p;
  }
  /** Its eyes and head on a point on screen (client pixels), or null to look away. */
  function lookAt(pt){
    if(!pt){att.target=null;return;}
    const r=canvas.getBoundingClientRect();if(!r.width)return;
    const k=VIEW.w/r.width,ex=r.left+(507+512-VIEW.x)/k,ey=r.top+(350+570-VIEW.y)/k;
    att.target={x:(pt.x-ex)*k,y:(pt.y-ey)*k};schedule();
  }
  /** One gesture. False when it isn't the moment (busy, asleep, flying). Petting
   * again while it's being petted holds it longer; dizzy in the air waits for the
   * landing. `force`: a reaction to his hands, which cuts in over an ambient gesture. */
  function gesture(kind,force=false){
    if(disposed||motion.matches||!Object.hasOwn(GESTURES,kind))return false;
    if(air){if(kind!=='dizzy')return false;air.thenAct=kind;return true;}
    if(!(ATTEND[scene]>0))return false;
    if(kind==='pet'&&act?.kind==='pet'&&act.t<=act.hold){act.hold=act.t+PET_HOLD;act.end=act.hold+1;if(act.t-act.heart>=HEART_GAP){act.heart=act.t;heart();}schedule();return true;}
    if(act&&!(force&&act.kind!=='dizzy'))return false;
    if(act&&seen)cut={from:seen,age:0};
    startAct(kind);return true;
  }
  function startAct(kind){
    act={kind,t:0,side:Math.random()<.5?-1:1};
    if(kind==='pet'){act.hold=PET_HOLD;act.end=PET_HOLD+1;act.heart=0;heart();}
    schedule();
  }
  /** Its reply is appearing (true), or the words stopped (false). */
  function talk(on){talking.on=!!on&&!disposed&&!motion.matches;if(talking.on)schedule();}

  // ── Flight ──
  // The script (time) runs takeoff 0 to HOLD, cruising HOLD to LAND (every
  // pose is constant there, so time can wait or jump across it), and landing
  // LAND to END. A scripted flight plays straight through. When he carries the
  // branch, time waits at HOLD until he lets go, and the owl chases the branch
  // on a spring: its lag is in artwork units (1024 per avatar width).
  const HOLD=2.6,LAND=4.05,END=6.9;
  function startAir(carried){
    air={carried,travel:false,branch:1,time:0,clock:-.96*2.2,freq:carried?2.2*1.7:2.2,age:0,lag:{x:0,y:0},vel:{x:0,y:0},lagWeight:0,moved:{x:0,y:0},bv:{x:0,y:0},bank:0,bankV:0,then:scene==='flying'?'idle':scene};
    scene='flying';transition=null;last=0;resize();schedule();
  }
  function stepAir(dt){
    const a=air,carried=a.carried,rate=!carried?1:a.time<HOLD?1.7:1.3;
    if(carried&&held&&a.time>=HOLD&&a.time<5.2)a.time=a.time>LAND?Math.max(LAND,a.time-dt*1.6):HOLD; // picked up again on the way down: climb back
    else if(carried&&!held&&a.time>=HOLD&&a.time<LAND)a.time=LAND;
    else a.time+=dt*rate;
    if(a.time>=END){
      const next=a.then;air=null;
      if(held&&!motion.matches){startAir(true);return;}
      scene=next;t=0;lastPose=null;transition=null;
      if(a.thenAct&&ATTEND[scene]>0&&!act)startAct(a.thenAct);
      resize();return;
    }
    a.age+=dt;
    // Travelling, it leaves its branch behind once it's up and finds it again as it comes down.
    const bare=a.travel&&a.time>=.95&&a.time<LAND;a.branch=Math.max(0,Math.min(1,a.branch+(bare?-dt:dt)/.25));
    // How hard it works: chasing the branch, or climbing after it.
    const m=a.moved;a.moved={x:0,y:0};
    if(dt>0){const k=Math.min(1,dt*10);a.bv.x+=(m.x/dt-a.bv.x)*k;a.bv.y+=(m.y/dt-a.bv.y)*k;}
    if(a.time>.9&&a.time<5.3){
      a.lag.x-=m.x;a.lag.y-=m.y;
      const w=9,z=.62;
      a.vel.x+=(-w*w*a.lag.x-2*z*w*a.vel.x)*dt;a.vel.y+=(-w*w*a.lag.y-2*z*w*a.vel.y)*dt;
      a.lag.x+=a.vel.x*dt;a.lag.y+=a.vel.y*dt;
      if(Math.abs(a.lag.x)>420){a.lag.x=Math.sign(a.lag.x)*420;a.vel.x=0;}
      if(a.lag.y<-420){a.lag.y=-420;a.vel.y=Math.max(0,a.vel.y);}
      if(a.lag.y>140){a.lag.y=140;a.vel.y=Math.min(0,a.vel.y);}
    }else{a.lag={x:0,y:0};a.vel={x:0,y:0};}
    a.lagWeight=ease((a.time-.9)/.3)*(1-ease((a.time-LAND)/1.15));
    const effort=Math.min(1,(Math.hypot(a.vel.x,a.vel.y)+.5*Math.hypot(a.bv.x,a.bv.y))/2500+Math.max(0,-a.bv.y)/3000);
    const target=a.time<HOLD||!carried?2.2*rate:a.time<=LAND?2.5+effort:2.2*rate;
    a.freq+=(target-a.freq)*Math.min(1,dt*4);a.clock+=a.freq*dt;
    // It leans into the way it's flying.
    const vx=a.bv.x+a.vel.x*a.lagWeight,lean=Math.max(-.34,Math.min(.34,vx*.00012))*env(a.time,1.0,1.4,4.6,5.3);
    a.bankV+=(60*(lean-a.bank)-12*a.bankV)*dt;a.bank+=a.bankV*dt;
  }
  /** He picked up the branch (true) or let go of it (false). `travel`: the owl
   * flies somewhere by itself, so the branch fades while it's up. */
  function hold(on,travel=false){
    held=!!on;
    if(!held||disposed||motion.matches)return;
    if(air){air.carried=true;air.travel=travel;return;}
    ensureFlight().then(()=>{if(held&&!air&&!disposed&&!motion.matches){startAir(true);air.travel=travel;}},()=>{});
  }
  /** It can fly now: animated, motion allowed and the flight artwork loaded. */
  function canFly(){return !disposed&&!motion.matches&&flightReady;}
  /** Up in the air, past the takeoff and before the landing. */
  function airborne(){return !!air&&air.time>.9&&air.time<LAND;}
  /** The branch moved this many CSS pixels while he carries it. */
  function carry(dx,dy){
    if(!air)return;
    const width=canvas.getBoundingClientRect().width;if(!width)return;
    const k=VIEW.w/width;air.moved.x+=dx*k;air.moved.y+=dy*k;
  }
  function preload(){if(!motion.matches)ensureFlight().catch(()=>{});}
  const visibility=()=>{stop();if(!document.hidden){draw();schedule();}};
  const preference=()=>{stop();if(motion.matches&&air){scene=air.then;air=null;}transition=null;t=motion.matches?stills[scene]:0;draw();schedule();};
  // A lost context (a GPU reset, too many canvases) is reported apart from missing artwork,
  // so the element can start again on a fresh canvas instead of staying a still image for good.
  const contextLost=e=>{e.preventDefault();stop();(options.onLost??options.onUnavailable)?.();};
  const observer=new IntersectionObserver(entries=>{visible=entries[0]?.isIntersecting??true;if(visible){draw();schedule();}else stop();});
  const sizeObserver=new ResizeObserver(resize);
  function destroy(){
    if(disposed)return;disposed=true;request++;stop();observer.disconnect();sizeObserver.disconnect();
    document.removeEventListener('visibilitychange',visibility);motion.removeEventListener('change',preference);canvas.removeEventListener('webglcontextlost',contextLost);
    for(const value of new Set(Object.values(textures)))gl.deleteTexture(value.tex);
    if(program)gl.deleteProgram(program);gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  try{
    program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertexShader));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragmentShader));gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));gl.useProgram(program);
    const n=80,verts=new Float32Array((n+1)*(n+1)*2),indices=new Uint16Array(n*n*6);let v=0,k=0;
    for(let y=0;y<=n;y++)for(let x=0;x<=n;x++){verts[v++]=x/n;verts[v++]=y/n;}
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){const a=y*(n+1)+x,b=a+1,c=a+n+1,d=c+1;indices.set([a,b,c,b,d,c],k);k+=6;}
    const vb=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,vb);gl.bufferData(gl.ARRAY_BUFFER,verts,gl.STATIC_DRAW);
    const attr=gl.getAttribLocation(program,'aPosition');gl.enableVertexAttribArray(attr);gl.vertexAttribPointer(attr,2,gl.FLOAT,false,0,0);
    const ib=gl.createBuffer();gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);count=indices.length;
    ['uBank','uSize','uOffset','uCamera','uRig','uWing','uWingShape','uWingPhase','uFeather','uTuck','uMode','uOpacity','uFoot','uFootMix','uTorso','uHead','uSecondary','uBranch','uLeaves','uExpression','uGaze'].forEach(name=>u[name]=gl.getUniformLocation(program,name));
    textures.original=texture(assets.original);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,textures.original.tex);
    gl.activeTexture(gl.TEXTURE2);textures.eyeMask=texture(eyeMask());
    gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,textures.original.tex);gl.activeTexture(gl.TEXTURE0);
    for(const [name,unit] of [['uArt',0],['uFootB',1],['uEyeMask',2],['uUnderwing',3]])gl.uniform1i(gl.getUniformLocation(program,name),unit);
    gl.clearColor(0,0,0,0);gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    ready=true;resize();observer.observe(canvas);sizeObserver.observe(canvas);document.addEventListener('visibilitychange',visibility);motion.addEventListener('change',preference);canvas.addEventListener('webglcontextlost',contextLost);schedule();
    return {setState,hold,carry,preload,lookAt,gesture,talk,canFly,airborne,destroy};
  }catch(error){destroy();throw error;}
}
