const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, pixels) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * Encode RGBA pixel buffer as standard Windows 32-bit BGRA BMP/DIB icon frame
 * (BITMAPINFOHEADER + bottom-up BGRA XOR mask + 1-bit padded AND mask).
 */
function encodeBmpDib(size, rgba) {
  const header = Buffer.alloc(40);
  const xorBytes = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andBytes = andRowBytes * size;

  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression = BI_RGB
  header.writeUInt32LE(xorBytes + andBytes, 20); // biSizeImage

  const xorMask = Buffer.alloc(xorBytes);
  const andMask = Buffer.alloc(andBytes);

  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // bottom-up DIB order
    for (let x = 0; x < size; x++) {
      const sIdx = (srcY * size + x) * 4;
      const dIdx = (y * size + x) * 4;
      const r = rgba[sIdx];
      const g = rgba[sIdx + 1];
      const b = rgba[sIdx + 2];
      const a = rgba[sIdx + 3];

      xorMask[dIdx] = b;
      xorMask[dIdx + 1] = g;
      xorMask[dIdx + 2] = r;
      xorMask[dIdx + 3] = a;

      if (a === 0) {
        const byteIdx = y * andRowBytes + (x >> 3);
        andMask[byteIdx] |= (0x80 >> (x & 7));
      }
    }
  }

  return Buffer.concat([header, xorMask, andMask]);
}

/**
 * Render crisp vector-scaled warm parchment stock candlestick badge at any square size.
 */
function renderIconRgba(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const s = size / 32;

  const blendPixel = (x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
    const idx = (y * size + x) * 4;
    const sa = a / 255;
    const da = pixels[idx + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    pixels[idx] = Math.round((r * sa + pixels[idx] * da * (1 - sa)) / outA);
    pixels[idx + 1] = Math.round((g * sa + pixels[idx + 1] * da * (1 - sa)) / outA);
    pixels[idx + 2] = Math.round((b * sa + pixels[idx + 2] * da * (1 - sa)) / outA);
    pixels[idx + 3] = Math.round(outA * 255);
  };

  const fillRoundedRect = (x0, y0, w, h, rad, r, g, b, a = 255) => {
    const x1 = x0 + w;
    const y1 = y0 + h;
    const minX = Math.max(0, Math.floor(x0 - 1));
    const maxX = Math.min(size - 1, Math.ceil(x1 + 1));
    const minY = Math.max(0, Math.floor(y0 - 1));
    const maxY = Math.min(size - 1, Math.ceil(y1 + 1));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const dx = Math.max(x0 + rad - px, 0, px - (x1 - rad));
        const dy = Math.max(y0 + rad - py, 0, py - (y1 - rad));
        const dist = Math.hypot(dx, dy) - rad;
        if (dist <= 0.5) {
          const cov = Math.min(1, Math.max(0, 0.5 - dist));
          blendPixel(x, y, r, g, b, Math.round(a * cov));
        }
      }
    }
  };

  // Outer warm taupe border + soft parchment gradient
  const margin = 1 * s;
  const rad = 7 * s;
  const x0 = margin;
  const y0 = margin;
  const w = size - margin * 2;
  const h = size - margin * 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dx = Math.max(x0 + rad - px, 0, px - (x0 + w - rad));
      const dy = Math.max(y0 + rad - py, 0, py - (y0 + h - rad));
      const dist = Math.hypot(dx, dy) - rad;
      if (dist <= 0.5) {
        const cov = Math.min(1, Math.max(0, 0.5 - dist));
        const t = y / size;
        if (dist > -1.15 * s) {
          blendPixel(x, y, 188, 174, 155, Math.round(255 * cov));
        } else {
          const r = Math.round(248 - t * 10);
          const g = Math.round(244 - t * 12);
          const b = Math.round(236 - t * 15);
          blendPixel(x, y, r, g, b, Math.round(255 * cov));
        }
      }
    }
  }

  // Subtle horizontal chart gridline
  fillRoundedRect(4.5 * s, 18.5 * s, 23 * s, 0.7 * s, 0, 140, 126, 110, 60);

  // Candle 1 (forest green)
  fillRoundedRect(7.4 * s, 12.2 * s, 1.4 * s, 13.8 * s, 0.5 * s, 28, 124, 84);
  fillRoundedRect(5.2 * s, 15.6 * s, 5.8 * s, 7.2 * s, 1.1 * s, 28, 124, 84);

  // Candle 2 (Claude terracotta)
  fillRoundedRect(15.3 * s, 9.4 * s, 1.4 * s, 14.6 * s, 0.5 * s, 217, 119, 87);
  fillRoundedRect(13.1 * s, 12.4 * s, 5.8 * s, 8.2 * s, 1.1 * s, 217, 119, 87);

  // Candle 3 (editorial crimson breakout)
  fillRoundedRect(23.2 * s, 5.5 * s, 1.4 * s, 15.8 * s, 0.5 * s, 196, 54, 54);
  fillRoundedRect(21.0 * s, 8.4 * s, 5.8 * s, 9.4 * s, 1.1 * s, 196, 54, 54);

  return pixels;
}

/**
 * Pack standard Windows ICO:
 * - <= 128px as uncompressed 32-bit BGRA BMP/DIB (100% compatible with GDI / Shell / Explorer)
 * - 256px as PNG (Windows Vista+ standard)
 */
function buildIco(sizes) {
  const images = sizes.map((sz) => {
    const rgba = renderIconRgba(sz);
    const data = sz >= 256 ? encodePngRgba(sz, sz, rgba) : encodeBmpDib(sz, rgba);
    return { size: sz, data };
  });

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += img.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...images.map((i) => i.data)]);
}

const assetsDir = path.resolve(__dirname, '../assets');
fs.mkdirSync(assetsDir, { recursive: true });
const icoPath = path.join(assetsDir, 'localstock.ico');
fs.writeFileSync(icoPath, buildIco([16, 24, 32, 48, 64, 128, 256]));
console.log('Generated Windows-compatible ICO:', icoPath);
