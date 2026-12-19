// The office's people (dashboard/public/office/people/) from Quaternius's Animated Men and Women packs
// (CC0, FBX only; see CREDITS.md there). For each character this writes one small .glb:
//   - vertices shared on position and skin, smooth normals, one draw per material (the FBX comes in a
//     hundred-odd runs of triangles), skin weights as bytes, the person 1.72 m tall
//   - with --clips, the body's clips: idle and walk with fewer keyframes, and "sit", the still middle
//     of the pack's "sit down, sit, stand up"
// then quantizes positions and normals and resamples the clips with gltf-transform. Run it from
// dashboard/client so three.js resolves from node_modules:
//
//   npm i --no-save @gltf-transform/core@4 @gltf-transform/functions@4 @gltf-transform/extensions@4
//   node scripts/office-people.mjs <in.fbx> <out.glb> [--clips]
//
// The office uses man-suit and woman-dress with --clips, and man-sweater, woman-casual, woman-jacket
// without; kit.ts says who plays whom.
import { readFileSync, writeFileSync, statSync } from "node:fs";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { prune, dedup, resample, quantize } from "@gltf-transform/functions";

// the exporter writes a binary .glb through a FileReader, which Node doesn't have
globalThis.FileReader = class { readAsArrayBuffer(b) { b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.({ target: this }); }); } };

const [src, out, flag] = process.argv.slice(2);
const HEIGHT = 1.72;
const buf = readFileSync(src);
const obj = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
obj.scale.setScalar(HEIGHT / new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()).y);

obj.traverse((o) => {
  if (!o.isSkinnedMesh) return;
  let g = o.geometry;
  for (const k of Object.keys(g.attributes)) if (!["position", "skinIndex", "skinWeight"].includes(k)) g.deleteAttribute(k);
  g = mergeVertices(g, 1e-3);
  g.computeVertexNormals();
  const idx = g.index.array, runs = g.groups.length ? g.groups : [{ start: 0, count: idx.length, materialIndex: 0 }];
  const byMat = new Map();
  for (const r of runs) { const list = byMat.get(r.materialIndex) || []; for (let i = r.start; i < r.start + r.count; i++) list.push(idx[i]); byMat.set(r.materialIndex, list); }
  const all = [];
  g.clearGroups();
  for (const mi of [...byMat.keys()].sort((x, y) => x - y)) { const list = byMat.get(mi); g.addGroup(all.length, list.length, mi); for (const v of list) all.push(v); }
  g.setIndex(new THREE.BufferAttribute(Uint16Array.from(all), 1));
  const sw = g.getAttribute("skinWeight"), si = g.getAttribute("skinIndex");
  const w8 = new Uint8Array(sw.count * 4), j8 = new Uint8Array(si.count * 4);
  for (let i = 0; i < sw.count; i++) {
    const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)], sum = w.reduce((a, b) => a + b, 0) || 1;
    const q = w.map((x) => Math.round((x / sum) * 255));
    q[q.indexOf(Math.max(...q))] += 255 - q.reduce((a, b) => a + b, 0);
    w8.set(q, i * 4);
    j8.set([si.getX(i), si.getY(i), si.getZ(i), si.getW(i)], i * 4);
  }
  g.setAttribute("skinWeight", new THREE.BufferAttribute(w8, 4, true));
  g.setAttribute("skinIndex", new THREE.BufferAttribute(j8, 4));
  o.geometry = g;
  const mats = (Array.isArray(o.material) ? o.material : [o.material]).map((m) => new THREE.MeshStandardMaterial({ name: m.name, color: m.color, roughness: 0.85 }));
  o.material = mats.length === 1 ? mats[0] : mats;
  console.log(`${o.name}: ${g.attributes.position.count} vertices, ${g.index.count / 3} triangles, ${runs.length} runs into ${g.groups.length} draws; materials ${mats.map((m) => m.name).join(" ")}`);
});

let clips = [];
if (flag === "--clips") {
  const named = (k) => obj.animations.find((a) => a.name.endsWith("_" + k));
  const lean = (c, name) => {
    c = c.clone(); c.name = name;
    c.tracks = c.tracks.filter((t) => {
      if (t.name.endsWith(".scale")) return false;
      if (!t.name.endsWith(".position")) return true;
      for (let i = t.getValueSize(); i < t.values.length; i++) if (Math.abs(t.values[i] - t.values[i % t.getValueSize()]) > 1e-4) return true;
      return false;
    });
    const every = name === "idle" ? 3 : 2; // the idle breathes; it doesn't need thirty keyframes a second
    c.tracks = c.tracks.map((t) => {
      const n = t.times.length, size = t.getValueSize(), keep = [];
      for (let i = 0; i < n; i++) if (i % every === 0 || i === n - 1) keep.push(i);
      return new t.constructor(t.name, keep.map((i) => t.times[i]), keep.flatMap((i) => Array.from(t.values.slice(i * size, (i + 1) * size))));
    });
    return c.optimize();
  };
  const seated = named("Sitting").tracks.filter((t) => !t.name.endsWith(".scale")).map((t) => {
    const val = Array.from(t.createInterpolant().evaluate(4.0));
    return new t.constructor(t.name, [0, 1], [...val, ...val]);
  });
  clips = [lean(named("Idle"), "idle"), lean(named("Walk"), "walk"), new THREE.AnimationClip("sit", 1, seated)];
}

const glb = await new GLTFExporter().parseAsync(obj, { binary: true, animations: clips, onlyVisible: false });
writeFileSync(out, Buffer.from(glb));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(out);
await doc.transform(prune(), dedup(), resample(), quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 14, quantizeNormal: 10 }));
await io.write(out, doc);
console.log(`wrote ${out}, ${Math.round(statSync(out).size / 1024)} KB${clips.length ? `, clips ${clips.map((c) => c.name).join(" ")}` : ""}`);
