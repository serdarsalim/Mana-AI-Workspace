// Mana icon packaging. Keep the approved owl; let the OS shape its own tile.
// Run on the Mac server: node dashboard/generate-icons.mjs
import sharp from 'sharp';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const icons = path.join(root, 'public', 'icons');
const source = path.join(icons, 'mana-owl.png');
// The source includes transparent margins around its existing light tile.
// macOS adds its own tile, so remove that extra inset and fill the corners.
const tile = { left: 82, top: 100, width: 1088, height: 1056 };
for (const [size, destination] of [
  [192, path.join(icons, 'icon-192.png')],
  [512, path.join(icons, 'icon-512.png')],
  [1024, path.join(icons, 'icon-1024.png')],
  [180, path.join(icons, 'apple-touch-icon.png')],
]) {
  await sharp(source).extract(tile)
    .resize(size, size, { fit: 'contain', background: '#f3f1ed' })
    .flatten({ background: '#f3f1ed' }).png().toFile(destination);
  console.log(`Created ${path.relative(root, destination)} (${size}x${size}, opaque)`);
}
// Finder custom icons bypass Tahoe's legacy app-icon inset. This macOS-only
// asset uses the standard 824px tile on a 1024px transparent canvas.
const macTile = await sharp(path.join(icons, 'icon-1024.png')).resize(824, 824)
  .composite([{ input: Buffer.from('<svg width="824" height="824"><rect width="824" height="824" rx="184" fill="white"/></svg>'), blend: 'dest-in' }])
  .png().toBuffer();
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: '#00000000' } })
  .composite([{ input: macTile, left: 100, top: 100 }]).png().toFile(path.join(icons, 'icon-macos.png'));
// The favicon keeps its small, transparent silhouette; it has no OS tile.
await sharp(source).resize(64, 64).png().toFile(path.join(root, 'client', 'public', 'favicon.png'));
const png = readFileSync(path.join(icons, 'icon-512.png')).toString('base64');
writeFileSync(path.join(icons, 'icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512"><image width="512" height="512" href="data:image/png;base64,${png}"/></svg>\n`);
