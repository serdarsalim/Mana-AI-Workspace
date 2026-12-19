// Binary export uses the same geometry and SVG designs as the live office.
import sharp from 'sharp';
import { rugSpec, rugImageSVG } from '../src/lib/office/models/rugs.mjs';
export { RUG_MODELS, rugSpec, makeRug } from '../src/lib/office/models/rugs.mjs';
export async function textureRugGLB(bytes,id){
 const spec=rugSpec(id);if(!spec)return bytes;
 const wide=spec.style==='office';
 const png=await sharp(Buffer.from(rugImageSVG(spec))).resize(wide?1536:768,wide?Math.round(1536*spec.d/spec.w):1152).png({palette:true,colours:128,dither:.15,compressionLevel:9}).toBuffer();
 const jlen=bytes.readUInt32LE(12),doc=JSON.parse(bytes.subarray(20,20+jlen).toString()),binAt=20+jlen,bin=bytes.subarray(binAt+8,binAt+8+bytes.readUInt32LE(binAt));
 const view=doc.bufferViews.length;doc.bufferViews.push({buffer:0,byteOffset:bin.length,byteLength:png.length});
 doc.images=[{bufferView:view,mimeType:'image/png'}];doc.samplers=[{magFilter:9729,minFilter:9987,wrapS:33071,wrapT:33071}];doc.textures=[{sampler:0,source:0}];
 const material=doc.materials.find(m=>m.name==='woven-pattern');material.pbrMetallicRoughness.baseColorTexture={index:0};material.alphaMode='MASK';material.alphaCutoff=.25;
 const combined=Buffer.concat([bin,png,Buffer.alloc((4-png.length%4)%4)]);doc.buffers[0].byteLength=combined.length;
 const json=Buffer.from(JSON.stringify(doc)),padded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]),out=Buffer.alloc(12+8+padded.length+8+combined.length);
 out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);out.writeUInt32LE(padded.length,12);out.writeUInt32LE(0x4e4f534a,16);padded.copy(out,20);
 const start=20+padded.length;out.writeUInt32LE(combined.length,start);out.writeUInt32LE(0x004e4942,start+4);combined.copy(out,start+8);return out;
}
