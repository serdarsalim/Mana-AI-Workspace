// Run on the server from dashboard/client: node scripts/office-catalogue.mjs [unpacked Kenney kit]
// Measures the exact transformed GLBs and renders a single sprite with headless Chrome.
// No running cockpit or external rendering dependencies required. Source: Kenney Furniture Kit, CC0.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, copyFile, mkdtemp, rm, rename } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OFFICE_MODELS, makeOfficeModel } from './office-models.mjs';
import { textureRugGLB } from './office-rugs.mjs';
const RETIRED_PLANTS=new Set(['kit-pottedPlant','kit-plantSmall1','kit-plantSmall2','kit-plantSmall3','office-succulent','office-fern','office-palm','office-planter']);
// GLTFExporter uses the browser FileReader API for its binary container.
globalThis.FileReader ??= class { readAsArrayBuffer(blob) { blob.arrayBuffer().then(v=>{this.result=v;this.onloadend?.();}); } };

const client = path.resolve(import.meta.dirname, '..');
const assets = path.resolve(client, '../public/office');
// Front corrections make local +z the visible front, with the back flush against -z walls.
const groups = {
  Tables: ['desk|Writing desk','deskCorner|Corner desk','sideTable|Side table','sideTableDrawers|Drawer table','table|Meeting table','tableRound|Round table','tableCross|Cross-leg table','tableGlass|Glass table','tableCoffee|Coffee table','tableCoffeeSquare|Square coffee table','tableCoffeeGlass|Glass coffee table','tableCoffeeGlassSquare|Square glass coffee table'],
  Seating: ['chair|Wood chair','chairCushion|Cushioned chair','chairDesk|Office chair','chairModernCushion|Modern chair','chairModernFrameCushion|Frame chair','chairRounded|Round-back chair','bench|Bench','benchCushion|Cushioned bench','benchCushionLow|Low bench','stoolBar|Round stool','stoolBarSquare|Square stool','loungeChair|Lounge chair','loungeChairRelax|Relax chair','loungeDesignChair|Design chair','loungeDesignSofa|Design sofa','loungeDesignSofaCorner|Corner design sofa','loungeSofa|Sofa','loungeSofaCorner|Corner sofa','loungeSofaLong|Long sofa','loungeSofaOttoman|Ottoman'],
  Storage: ['bookcaseClosed|Bookcase','bookcaseClosedDoors|Bookcase with doors','bookcaseClosedWide|Wide bookcase','bookcaseOpen|Open bookcase','bookcaseOpenLow|Low bookcase','cabinetTelevision|Low cabinet','cabinetTelevisionDoors|Low cabinet with doors','cardboardBoxClosed|Closed box','cardboardBoxOpen|Open box','coatRackStanding|Coat stand','trashcan|Waste bin'],
  Kitchen: ['kitchenCabinet|Kitchen cabinet','kitchenCabinetDrawer|Kitchen drawers','kitchenCabinetCornerInner|Corner cabinet','kitchenCabinetCornerRound|Round corner cabinet','kitchenBar|Kitchen bar','kitchenBarEnd|Bar end','kitchenFridgeSmall|Small fridge'],
  Lighting: ['lampRoundFloor|Round floor lamp','lampSquareFloor|Square floor lamp'],
  Plants: ['pottedPlant|Potted plant','plantSmall1|Small plant','plantSmall2|Flowering plant','plantSmall3|Leaf plant'],
  Technology: ['laptop|Laptop'],
  'Desk props': ['books|Books'],
  Rugs: ['rugRectangle|Rectangle rug','rugRound|Round rug','rugRounded|Rounded rug','rugSquare|Square rug'],
};
const colors = { wood:'#b98a5e', metal:'#4f5a72', metalDark:'#2f374a' };
const entries = [];
async function writeChanged(file,bytes){try{if((await readFile(file)).equals(Buffer.from(bytes)))return;}catch{}const tmp=file+'.'+process.pid+'.tmp';await writeFile(tmp,bytes);await rename(tmp,file);}
await mkdir(path.join(assets,'furniture'),{recursive:true});
for (const [category, models] of Object.entries(groups)) for (const model of models) {
  const [file,label] = model.split('|');
  if (process.argv[2]) {
    const src=path.join(process.argv[2], 'Models/GLTF format',file+'.glb');
    const dst=path.join(assets,'furniture',file+'.glb');
    // Existing model bytes are preserved; the pack is only the source for new files.
    try { await readFile(dst); } catch { await copyFile(src,dst); }
  }
  const bytes=await readFile(path.join(assets,'furniture',file+'.glb'));
  const version=createHash('sha256').update(bytes).digest('hex').slice(0,12);
  entries.push({key:'kit-'+file,label,category,...(RETIRED_PLANTS.has('kit-'+file)?{hidden:true}:{}),url:`furniture/${file}.glb?v=${version}`,scale:1.9,colors,
    // In this pack all floor seats have their back at -z, including chairDesk.
    // Keep this explicit: future packs can have different front axes.
    front: 0,
    surface:['Technology','Desk props'].includes(category)||file.startsWith('plantSmall')?'prop':'floor',solid:category!=='Rugs',wander:null,
    supports:['Tables','Storage','Kitchen'].includes(category)&&!['coatRackStanding','trashcan','cardboardBoxClosed','cardboardBoxOpen','kitchenFridgeSmall'].includes(file)});
}
for (const spec of OFFICE_MODELS) {
  const bytes=await textureRugGLB(Buffer.from(await new GLTFExporter().parseAsync(makeOfficeModel(spec.id),{binary:true})),spec.id);
  const file='office'+spec.id[0].toUpperCase()+spec.id.slice(1);
  await writeChanged(path.join(assets,'furniture',file+'.glb'),bytes);
  const version=createHash('sha256').update(bytes).digest('hex').slice(0,12);
  entries.push({key:'office-'+spec.id,label:spec.label,category:spec.category,...(RETIRED_PLANTS.has('office-'+spec.id)?{hidden:true}:{}),url:`furniture/${file}.glb?v=${version}`,scale:1,colors:{},front:0,surface:spec.surface,solid:spec.category!=='Rugs',wander:null,supports:spec.supportHeight!==undefined,supportHeight:spec.supportHeight});
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profile=await mkdtemp(path.join(tmpdir(),'office-catalogue-'));
// A temporary loopback server only supplies generator modules and assets. It is never an app URL.
const server=createServer(async(req,res)=>{
  try {
    const u=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    const base=u.startsWith('/office/')?assets:client;
    const file=path.resolve(base,'.'+(u.startsWith('/office/')?u.slice(7):u));
    if(!file.startsWith(base+path.sep))throw Error('path');
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.glb')?'model/gltf-binary':'text/html');
    res.end(await readFile(file));
  }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','about:blank'],{stdio:'ignore'});
try {
  let port;
  for(let n=0;n<400&&!port;n++){await sleep(100);try{port=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}}
  if(!port)throw Error('Chrome did not start');
  const tabs=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no;});
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}};
  const cdp=(method,params={})=>new Promise((ok,no)=>{const id=++seq;pending.set(id,[ok,no]);ws.send(JSON.stringify({id,method,params}));});
  await cdp('Page.navigate',{url:base+'/package.json'});await sleep(200);
  const result=await cdp('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
    const THREE=await import('/node_modules/three/build/three.module.js');
    const map=document.createElement('script');map.type='importmap';map.textContent=JSON.stringify({imports:{three:'/node_modules/three/build/three.module.js'}});document.head.append(map);
    const {GLTFLoader}=await import('/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
    const loader=new GLTFLoader(),entries=${JSON.stringify(entries)};
    const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});renderer.setSize(128,128);renderer.setPixelRatio(1);
    renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
    const scene=new THREE.Scene();scene.add(new THREE.HemisphereLight(0xffffff,0x665544,3));
    const sun=new THREE.DirectionalLight(0xffffff,3);sun.position.set(3,6,5);scene.add(sun);
    const camera=new THREE.OrthographicCamera(-1,1,1,-1,0.01,100);
    const sprite=document.createElement('canvas');sprite.width=128*8;sprite.height=128*Math.ceil(entries.length/8);const ctx=sprite.getContext('2d');
    for(let n=0;n<entries.length;n++){
      const e=entries[n],model=(await loader.loadAsync('/office/'+e.url)).scene;
      model.rotation.y=e.front;model.scale.setScalar(e.scale);model.updateMatrixWorld(true);
      const bounds=new THREE.Box3().setFromObject(model),size=bounds.getSize(new THREE.Vector3()),centre=bounds.getCenter(new THREE.Vector3());
      model.position.set(-centre.x,-bounds.min.y,-centre.z);
      model.traverse(o=>{if(!o.isMesh)return;for(const mat of Array.isArray(o.material)?o.material:[o.material]){if(e.colors[mat.name])mat.color.set(e.colors[mat.name]);if(!e.key.startsWith("office-")){mat.metalness=Math.min(mat.metalness||0,0.1);mat.roughness=Math.max(mat.roughness||0,0.75);}}});
      e.foot=[size.x,size.z].map(v=>Number(v.toFixed(5)));e.height=Number(size.y.toFixed(5));e.thumb=n;
      // The actual horizontal top triangles preserve round tops and the hole in a corner desk.
      // These are also used by server validation, without loading Three or any GLBs there.
      model.updateMatrixWorld(true);
      if(e.supports){
        const height=e.supportHeight??e.height, triangles=[];
        model.traverse(o=>{if(!o.isMesh)return;const a=o.geometry.attributes.position,ix=o.geometry.index;
          for(let k=0;k<(ix?ix.count:a.count);k+=3){const v=[0,1,2].map(j=>new THREE.Vector3().fromBufferAttribute(a,ix?ix.getX(k+j):k+j).applyMatrix4(o.matrixWorld));
            if(v.every(p=>Math.abs(p.y-height)<.004) && Math.abs((v[1].x-v[0].x)*(v[2].z-v[0].z)-(v[1].z-v[0].z)*(v[2].x-v[0].x))>1e-7)triangles.push(v.flatMap(p=>[Number(p.x.toFixed(5)),Number(p.z.toFixed(5))]));
          }});
        if(!triangles.length)throw Error('No usable top for '+e.label);
        e.top={height,triangles};
      }
      delete e.supports;delete e.supportHeight;
      scene.add(model);const target=new THREE.Vector3(0,size.y/2,0);camera.position.copy(target).add(new THREE.Vector3(3,2.5,4));camera.lookAt(target);camera.updateMatrixWorld(true);
      const corners=[];for(const x of [-size.x/2,size.x/2])for(const y of [0,size.y])for(const z of [-size.z/2,size.z/2])corners.push(new THREE.Vector3(x,y,z).applyMatrix4(camera.matrixWorldInverse));
      const span=Math.max(...corners.map(v=>Math.max(Math.abs(v.x),Math.abs(v.y))))*1.15;
      camera.left=camera.bottom=-span;camera.right=camera.top=span;camera.updateProjectionMatrix();renderer.render(scene,camera);
      ctx.drawImage(renderer.domElement,(n%8)*128,Math.floor(n/8)*128);scene.remove(model);
    }
    renderer.dispose();return{entries,png:sprite.toDataURL('image/png').split(',')[1]};
  })()`});
  if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
  const {entries:measured,png}=result.result.value;
  const webp=await sharp(Buffer.from(png,'base64')).webp({quality:85,alphaQuality:90}).toBuffer();
  const hash=createHash('sha256').update(webp).digest('hex').slice(0,12), sprite=`catalogue-${hash}.webp`;
  await writeChanged(path.join(assets,sprite),webp);
  const source=`// Generated by client/scripts/office-catalogue.mjs. Do not hand-edit measurements.\nexport interface TopSurface { height: number; triangles: number[][] }\nexport interface CatalogueEntry { key: string; label: string; category: string; url: string; scale: number; colors: Record<string,string>; front: number; surface: "floor" | "prop"; solid: boolean; wander: [number,number] | null; foot: [number,number]; height: number; thumb: number; hidden?: boolean; top?: TopSurface }\nexport const CATALOGUE: CatalogueEntry[] = ${JSON.stringify(measured,null,2)};\nexport const CATALOGUE_BY_KEY = new Map(CATALOGUE.map(e=>[e.key,e]));\nexport const CATALOGUE_SPRITE = "/office/${sprite}";\nexport const THUMB_SIZE = 128, THUMB_COLUMNS = 8, THUMB_ROWS = ${Math.ceil(measured.length/8)};\n`;
  await writeChanged(path.join(client,'src/lib/office/catalogue.gen.ts'),source);
  console.log(`${measured.length} measured models; ${sprite} (${webp.length} bytes)`);ws.close();
}finally{chrome.kill();server.close();await sleep(500);await rm(profile,{recursive:true,force:true});}
