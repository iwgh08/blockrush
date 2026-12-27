// 홈 화면 아이콘 PNG 만들기 (외부 라이브러리 없음): npm run icons
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// icon.svg와 같은 그림 (64x64 기준 좌표)
const BG = [0x0a, 0x0d, 0x18];
const BLOCKS = [
  [18, 8, '#c45cf0'], [27, 8, '#c45cf0'], [36, 8, '#c45cf0'], [27, 17, '#c45cf0'],
  [9, 38, '#3ec5f0'], [9, 47, '#3ec5f0'], [18, 47, '#f5cf3d'], [36, 47, '#46d17a'],
  [45, 47, '#46d17a'], [45, 38, '#f0506e'], [36, 38, '#f0506e'], [18, 38, '#f5cf3d'],
];

function hex(c) {
  const n = parseInt(c.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function render(size) {
  const k = size / 64;
  const px = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) px.set(BG, i * 3);
  for (const [bx, by, color] of BLOCKS) {
    const rgb = hex(color);
    const x0 = Math.round(bx * k);
    const y0 = Math.round(by * k);
    const s = Math.round(9 * k);
    const gap = Math.max(1, Math.round(k * 0.8));
    const bevel = Math.max(1, Math.round(s * 0.13));
    for (let y = y0 + gap; y < y0 + s - gap; y++) {
      for (let x = x0 + gap; x < x0 + s - gap; x++) {
        let c = rgb;
        if (y < y0 + gap + bevel) c = rgb.map((v) => Math.round(v + (255 - v) * 0.38));
        else if (y >= y0 + s - gap - bevel) c = rgb.map((v) => Math.round(v * 0.62));
        px.set(c, (y * size + x) * 3);
      }
    }
  }
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    px.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) {
  const file = path.join(OUT, `icon-${size}.png`);
  fs.writeFileSync(file, render(size));
  console.log('wrote', file);
}
