#!/usr/bin/env node
/**
 * Generates the installable-app icons in client/public/pwa-icons/ (#788): a graphite tile with a cyan "Z" mark,
 * in the Titan Zero palette (#0B0D10 base, restrained cyan accent). Pure Node (zlib); no image library.
 * "any" icons have rounded corners; "maskable" icons fill the square and keep the mark inside the 80% safe zone.
 *
 * Usage: node scripts/generate-pwa-icons.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../client/public/pwa-icons/', import.meta.url);
const BASE = [0x0b, 0x0d, 0x10], RING = [0x23, 0x2a, 0x33], MARK = [0x22, 0xd3, 0xee];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x + 0.5, y + 0.5);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Distance from point p to segment ab, in the unit square.
function segment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
// Coverage of a shape edge for simple anti-aliasing: 1 inside, 0 outside, a ramp across one pixel.
const cover = (signed, px) => Math.max(0, Math.min(1, 0.5 - signed / px));

function icon(size, maskable) {
  const scale = maskable ? 0.62 : 0.78; // mark size relative to the tile; maskable stays inside the safe zone
  const px = 1 / size, half = scale / 2, stroke = 0.09 * scale;
  const left = 0.5 - half * 0.7, right = 0.5 + half * 0.7, top = 0.5 - half * 0.62, bottom = 0.5 + half * 0.62;
  return png(size, (x, y) => {
    const u = x / size, v = y / size;
    // Tile: rounded square for "any", full square for "maskable".
    let tile = 1;
    if (!maskable) {
      const r = 0.22, qx = Math.max(Math.abs(u - 0.5) - (0.5 - r), 0), qy = Math.max(Math.abs(v - 0.5) - (0.5 - r), 0);
      tile = cover(Math.hypot(qx, qy) - r, px);
    }
    if (tile === 0) return [0, 0, 0, 0];
    // Ring around the mark.
    const ringDist = Math.abs(Math.hypot(u - 0.5, v - 0.5) - half * 1.08) - stroke * 0.35;
    const ring = cover(ringDist, px);
    // "Z": top bar, diagonal, bottom bar.
    const z = Math.min(segment(u, v, left, top, right, top), segment(u, v, right, top, left, bottom), segment(u, v, left, bottom, right, bottom)) - stroke / 2;
    const mark = cover(z, px);
    const mix = (a, b, t) => a.map((c, i) => Math.round(c * (1 - t) + b[i] * t));
    const color = mix(mix(BASE, RING, ring), MARK, mark);
    return [...color, Math.round(255 * tile)];
  });
}

mkdirSync(OUT, { recursive: true });
const files = {
  'icon-192.png': icon(192, false),
  'icon-512.png': icon(512, false),
  'icon-192-maskable.png': icon(192, true),
  'icon-512-maskable.png': icon(512, true),
  'apple-touch-icon.png': icon(180, true),
};
for (const [name, data] of Object.entries(files)) {
  writeFileSync(new URL(name, OUT), data);
  console.log('wrote client/public/pwa-icons/' + name + ' (' + data.length + ' bytes)');
}
