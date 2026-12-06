const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildPng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcoFromPng(pngBuf, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(1, 4); // 1 image

  const entry = Buffer.alloc(16);
  entry[0] = size === 256 ? 0 : size;
  entry[1] = size === 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12);

  return Buffer.concat([header, entry, pngBuf]);
}

function inRoundedRect(x, y, rx, ry, rw, rh, rad) {
  if (x < rx || x >= rx + rw || y < ry || y >= ry + rh) return false;
  const cx = Math.max(rx + rad, Math.min(x, rx + rw - rad));
  const cy = Math.max(ry + rad, Math.min(y, ry + rh - rad));
  return (x - cx) ** 2 + (y - cy) ** 2 <= rad ** 2;
}

const size = 256;
const rgba = Buffer.alloc(size * size * 4);

for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const idx = (y * size + x) * 4;
    if (!inRoundedRect(x, y, 8, 8, 240, 240, 48)) {
      rgba[idx + 3] = 0;
      continue;
    }

    // Background gradient indigo -> cyan-slate
    const t = (x + y) / (2 * size);
    let r = Math.round(30 + (15 - 30) * t);
    let g = Math.round(27 + (23 - 27) * t);
    let b = Math.round(75 + (42 - 75) * t);

    // PC monitor frame
    const inMonitorOuter = inRoundedRect(x, y, 42, 54, 134, 100, 14);
    const inMonitorInner = inRoundedRect(x, y, 52, 64, 114, 80, 6);
    const inStand = (x >= 96 && x <= 122 && y >= 154 && y <= 170) || (x >= 78 && x <= 140 && y >= 168 && y <= 178);

    // Phone overlay frame (cyan)
    const inPhoneOuter = inRoundedRect(x, y, 138, 92, 76, 122, 16);
    const inPhoneInner = inRoundedRect(x, y, 146, 104, 60, 96, 8);

    if (inPhoneOuter && !inPhoneInner) {
      r = 34; g = 211; b = 238;
    } else if (inPhoneInner) {
      r = 15; g = 23; b = 42;
    } else if ((inMonitorOuter && !inMonitorInner) || inStand) {
      r = 248; g = 250; b = 252;
    } else if (inMonitorInner) {
      r = 99; g = 102; b = 241;
    }

    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
  }
}

const outDir = path.resolve(__dirname, '../build');
fs.mkdirSync(outDir, { recursive: true });
const pngBuf = buildPng(size, rgba);
const icoBuf = buildIcoFromPng(pngBuf, size);
fs.writeFileSync(path.join(outDir, 'icon.png'), pngBuf);
fs.writeFileSync(path.join(outDir, 'icon.ico'), icoBuf);
console.log('Generated icon.png and icon.ico');
