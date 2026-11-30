// Codificador GIF89a mínimo para quadros indexados (paleta de 256 cores), com laço infinito.

function lzw(indices, minCode = 8) {
  const clear = 1 << minCode, eoi = clear + 1;
  const out = [];
  let cur = 0, nbits = 0;
  let size = minCode + 1;
  const emit = (code) => {
    cur |= code << nbits;
    nbits += size;
    while (nbits >= 8) { out.push(cur & 255); cur >>>= 8; nbits -= 8; }
  };
  let dict = new Map();
  let next = eoi + 1;
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    if (dict.has(key)) { prefix = dict.get(key); continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << size && size < 12) size++;
    } else {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      size = minCode + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (nbits > 0) out.push(cur & 255);
  return out;
}

/** frames: Uint8Array[] de largura×altura; palette: [[r,g,b] × 256]; delay em centésimos de segundo. */
export function encodeGIF(frames, width, height, palette, delay = 50) {
  const b = [];
  const str = (s) => { for (const c of s) b.push(c.charCodeAt(0)); };
  const u16 = (v) => b.push(v & 255, (v >> 8) & 255);
  str("GIF89a");
  u16(width); u16(height);
  b.push(0xf7, 0, 0);
  for (let i = 0; i < 256; i++) { const c = palette[i] || [0, 0, 0]; b.push(c[0], c[1], c[2]); }
  b.push(0x21, 0xff, 11); str("NETSCAPE2.0"); b.push(3, 1, 0, 0, 0);
  for (const f of frames) {
    b.push(0x21, 0xf9, 4, 0); u16(delay); b.push(0, 0);
    b.push(0x2c); u16(0); u16(0); u16(width); u16(height); b.push(0);
    b.push(8);
    const data = lzw(f, 8);
    for (let i = 0; i < data.length; i += 255) {
      const chunk = data.slice(i, i + 255);
      b.push(chunk.length, ...chunk);
    }
    b.push(0);
  }
  b.push(0x3b);
  return new Uint8Array(b);
}

/** Amplia um quadro indexado por fator inteiro (vizinho mais próximo), invertendo para norte em cima. */
export function upscaleIndexed(indices, size, factor) {
  const w = size * factor;
  const out = new Uint8Array(w * w);
  for (let y = 0; y < w; y++) {
    const sy = size - 1 - Math.floor(y / factor);
    for (let x = 0; x < w; x++) out[y * w + x] = indices[sy * size + Math.floor(x / factor)];
  }
  return out;
}
