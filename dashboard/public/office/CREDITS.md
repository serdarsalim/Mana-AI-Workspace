# the office: credits

The third-party model packs listed below are CC0 (public domain dedication). The generated local character and its tooling have separate provenance below. None of those licences asks for credit; it's given anyway. The original Mana office assets below are generated from source in this repository. Each licence was checked on download on 2026-10-23, on the source's own page or in the pack's licence file.

## people: the office cast, Quaternius kit parts (CC0)

The five writers' default appearances (`people/*-kit-motion.glb`) are assembled from Quaternius's Universal Base Characters (Standard, free) and Modular Character Outfits - Fantasy (Standard, free), both CC0 1.0. Heads, hands, hair and some lower-body and shoe parts come from the packs; shirts and blouses are generated from the neutral base forms, textures are recoloured and geometry is cut and reshaped. Recipes, scripts, provenance and archive hashes are in `extensions/newsroom/tool/assets/kit-cast/`. The rig and motion credits are the same as the classics' below. Picker portraits are local renders of the GLBs.

## people: Quaternius, Animated Men Pack and Animated Women Pack (CC0)

https://quaternius.com/packs/animatedmen.html and https://quaternius.com/packs/animatedwomen.html (both February 2019). Licence: CC0, as each pack's page states ("free to use in personal and commercial projects"). The Smooth_ FBX files were downloaded from the packs' own folders on 2026-10-23.

| file | from | plays |
|---|---|---|
| `people/man-suit.glb` | Smooth_Male_Suit.fbx | promises (receipts_dept); also carries the men's clips |
| `people/man-sweater.glb` | Smooth_Male_LongSleeve.fbx | courts desk |
| `people/woman-casual.glb` | Smooth_Female_Casual.fbx | products desk |
| `people/woman-dress.glb` | Smooth_Female_Dress.fbx | politics desk; also carries the women's clips |
| `people/woman-jacket.glb` | Smooth_Female_Alternative.fbx | entertainment (front_row) |

Changed from the packs: converted from FBX, vertices shared with smooth normals, one draw per material, weights as bytes, positions and normals quantized, everyone 1.72 m tall, and the clips cut to idle, walk and the seated pose (the still middle of the pack's "sitting"). The script is `dashboard/client/scripts/office-people.mjs`. These files are now the source surfaces for the authored versions below; the room no longer loads them.

### Authored motion (2026-10-29)

The room plays `people/man-suit-motion.glb`, `man-sweater-motion.glb`, `woman-casual-motion.glb`, `woman-dress-motion.glb` and `woman-jacket-motion.glb`. Each keeps its classic's surface, materials and skin weights (Quaternius, CC0) on a canonical 66-joint rig, with every clip rebaked for that body and its seat, keyboard, cup and sip contacts solved offline. The rig and the library clips (idle, sitting, sitting down and getting up, talking seated and standing, idle listening, the cup grip) are [Mesh2Motion](https://github.com/Mesh2Motion/mesh2motion-app/tree/eef2de986dab53283cb636f860d502d64b8073e7), CC0. Walking, laptop typing and coffee sipping are recorded motion from the CMU Graphics Lab Motion Capture Database (takes 07_01, 79_85 and 79_41), free for research and commercial use, in Bruce Hahne's BVH conversion. The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217. Each GLB has a `.NOTICE.txt` and a `.source.json` (clips, contacts, hashes) beside it. Bake and pack scripts, pinned inputs, licences and rebuild steps are in `extensions/newsroom/tool/assets/classic-motion/`. The clothes in each desk's colour are still done in code; the hands and feet are not.

## furniture: Kenney, Furniture Kit 1.0 (CC0)

https://kenney.nl/assets/furniture-kit. Licence: `License.txt` in the pack, "Creative Commons Zero, CC0".

`furniture/`: desk, chairDesk, laptop, kitchenCabinet, kitchenCoffeeMachine, kitchenFridgeSmall, coatRackStanding, bookcaseOpen, books, trashcan, sideTable, loungeChair, lampRoundFloor, pottedPlant, plantSmall2, rugRectangle, tableCoffee. Unchanged; the colours are set in code.

### Furniture bank (2026-10-24)

60 floor models from the same official pack, downloaded from https://kenney.nl/assets/furniture-kit on 2026-10-24. The source page states CC0; the included `License.txt` also states Creative Commons Zero and permits personal, educational and commercial use. A copy is kept as `KENNEY-LICENSE.txt`. The archive calls itself Furniture Kit (2.0); the website lists the 2018 release as 1.0.

The complete curated file list, human labels, categories and orientation corrections are in `dashboard/client/scripts/office-catalogue.mjs`. It copies new GLBs unchanged, preserves existing files, applies palette/scale/front correction at render time, measures their floor bounds and height, and renders the transparent WebP thumbnail sprite. `catalogue.gen.ts` records those measured bounds and content-versioned model URLs. Thumbnails are derived from these CC0 models. The bank credits Kenney in its footer.

### Furniture and props expansion (2026-10-26)

The library now offers 116 pieces: the 60 floor pieces above, the existing Kenney laptop and books, and 54 original Mana office models. The original models are authored in `dashboard/client/scripts/office-models.mjs`, exported as `furniture/office*.glb` by `office-catalogue.mjs`. They use geometry and materials only, with no downloaded images, textures or external model sources.

Original pieces include single/ultrawide/dual/triple/six-screen monitors, computers, full/half server racks, networking and audio equipment, printers, desks, storage, boards, kitchen equipment, plants and desktop accessories. The sprite is generated from the same models used in the room. GLBs load on demand; the complete thumbnail sprite is about 132 KB.

`surface: "prop"` allows a piece to sit on the floor or a supporting top. The generator extracts horizontal top triangles from tables and cabinets, so round tops and corner desks keep their actual shapes. `parent` identifies a supporting item; `y` is its measured top height. Shared client/server validation checks the whole footprint against that top. Moving or turning a support carries its props, copying includes them, and removing a support lowers its props to the floor. Props on surfaces do not block walking. Existing rooms need no migration.

Regenerate on the Pro: `cd dashboard/client && node scripts/office-catalogue.mjs`. Run `pnpm test:office` in `dashboard`, and `node dashboard/scripts/office-shot.mjs --check surfaces --full` for isolated mouse checks (add `--size 390x844` for touch). These browser checks intercept saves and never change the owner's room.

## extras: The Office Pack (a bundle by dook) on Poly Pizza, CC0 pieces only

https://poly.pizza/bundle/The-Office-Pack-UGIy7YcQP9. The bundle mixes CC-BY 3.0 and CC0 models (42 of its 127 are CC0). Only pieces whose own page says CC0 1.0 are used here.

| file | model | by | page |
|---|---|---|---|
| `extra/printer.glb` | Printer | CreativeTrio | https://poly.pizza/m/77K2TCL5Lz |
| `extra/light-desk.glb` | Light Desk | Quaternius | https://poly.pizza/m/uJDWrSJGVH |
| `extra/houseplant-cactus.glb` | Houseplant | Quaternius | https://poly.pizza/m/Kr4kr7OCCQ |
| `extra/houseplant-leafy.glb` | Houseplant | Quaternius | https://poly.pizza/m/bfLOqIV5uP |
| `extra/houseplant-snake.glb` | Houseplant | Quaternius | https://poly.pizza/m/VtJh4Irl4w |
| `extra/cardboard-boxes.glb` | Cardboard Boxes | Quaternius | https://poly.pizza/m/V9KbWC8Vd6 |

## made in code

The room, the window and the Golden Gate behind it (painted on a canvas, lit by San Francisco's time of day), the checker's door in the back wall with its frosted pane and the light under it, the desks' name plates, the notice board, the published tray, the ledger, the decaf mug, the docket binder, the energy drinks, paper and letters. The teapot is three.js's `TeapotGeometry` (the Utah teapot).

## swapping a piece

Drop another `.glb` into this folder and point its entry in `dashboard/client/src/components/newsroom/office/kit.ts` at it. Pieces are re-centred on their footprint and stood on the floor when they load, so only the size needs setting (a Kenney scale, or a height in metres). Add the source and licence here.


### Detailed interiors (2026-10-27)

24 further original Mana models are authored in `dashboard/client/scripts/office-interiors.mjs`: oak and sage fitted cabinets, a sink unit, fluted island, oven tower, refrigerator, espresso machine, kettle, toaster, dish rack, serving cart, dining table, task and executive chairs, lounge chair and sofa, brass and opal lamps, plus monstera, fiddle-leaf fig, bird of paradise, kentia palm, Boston fern and rubber plant. Curved geometry, leaf blades, stems, hardware and materials are exported directly; there are no third-party textures or new external asset licences. The complete bank now has 140 pieces and a roughly 166 KB shared thumbnail sprite. Repeated geometry is shared inside each GLB, and models download only when used.


### Persian and woven rugs (2026-10-27)

21 original rug designs are generated in `dashboard/client/scripts/office-rugs.mjs`: 12 Persian-style medallion, floral, garden and geometric patterns (including an indigo runner), two plain navy desk-row sizes, five woven colour variants and two round rugs. The ornaments, guards, fringes, texture grain and palettes are authored in SVG, rasterized at build time and embedded in the GLBs. These are original decorative interpretations, with no downloaded rug photographs or external textures. Each model loads its embedded pattern only when placed; rugs remain passable floor decoration. Eight earlier simple plant entries are hidden from the furniture bank while retained for older saved layouts. The bank offers 153 pieces, including 25 rugs and six detailed plants.

## Local stylized-realism character (2026-10-29)

`people/local-navy.glb` replaces the earlier procedural prototype. Its surface is reconstructed locally from Mana's approved character concept using Pixal3D native Metal inference, with fitted glasses, reference-aligned color, non-metallic materials, smooth skin weights and a calibrated A-pose humanoid rig. Editable Blender source, pinned generation inputs, scripts, checks and full tooling licences are in `extensions/newsroom/tool/assets/local-navy-v2/`. No hosted image-to-3D service is used by the cockpit.

The rig and motion clips are from [Mesh2Motion](https://github.com/Mesh2Motion/mesh2motion-app/tree/eef2de986dab53283cb636f860d502d64b8073e7): `Idle_Subtle`, `Walk_Formal` and `Sitting_Idle`, retargeted to this character. Art assets, rigs and animations are CC0. Generation dependencies include [Pixal3D native](https://github.com/raven38/pixal3d.cpp) and the [pinned model set](https://huggingface.co/raven38/pixal3d-sv-q8_0-v1/tree/46d399ac986f45a0d7f5b1ca5058614d8729a131); MIT component notices and the separate DINOv3 agreement are retained with the source. Model weights remain in the local build cache and are not shipped to browsers. The old prototype's MakeHuman/MPFB source remains in `extensions/newsroom/tool/assets/local-navy/` for history; it is no longer the live character asset.

Picker portraits are local renders of their corresponding GLBs; the classic models retain their pack credits above.

## Local Draco geometry decoder

`decoders/draco/`: the glTF decoder files bundled with Three.js 0.186.1. [Google Draco](https://github.com/google/draco) is Apache-2.0; the complete licence is included beside the decoder. This lets detailed character geometry download compressed and decode locally in a worker, without a third-party CDN.
