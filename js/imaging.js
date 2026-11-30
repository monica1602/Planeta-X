// Estatística robusta, empilhamento, subtração e visualização das imagens.

export function finiteValues(img) {
  const out = [];
  for (let i = 0; i < img.length; i++) if (Number.isFinite(img[i])) out.push(img[i]);
  return out;
}

export function median(arr) {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, (p / 100) * (sorted.length - 1)));
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/** Fundo (mediana) e ruído (1,4826·MAD), com uma iteração de corte a 3σ. */
export function robustStats(img) {
  let v = finiteValues(img);
  let med = median(v);
  let sig = 1.4826 * median(v.map((x) => Math.abs(x - med)));
  if (sig > 0) {
    v = v.filter((x) => Math.abs(x - med) < 3 * sig);
    med = median(v);
    sig = 1.4826 * median(v.map((x) => Math.abs(x - med)));
  }
  return { median: med, sigma: sig || 1e-9 };
}

/** Mediana pixel a pixel de um conjunto de quadros (ignora NaN). */
export function medianStack(frames, size) {
  const n = size * size;
  const out = new Float32Array(n).fill(NaN);
  if (!frames.length) return out;
  const buf = new Float64Array(frames.length);
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (const f of frames) {
      const v = f.data ? f.data[i] : f[i];
      if (Number.isFinite(v)) buf[k++] = v;
    }
    if (k) {
      const s = buf.subarray(0, k).sort();
      out[i] = k % 2 ? s[k >> 1] : (s[(k >> 1) - 1] + s[k >> 1]) / 2;
    }
  }
  return out;
}

/** OR das máscaras de qualidade (bit 1 = ruim, bit 2 = artefato) presentes em pelo menos metade dos quadros. */
export function combineMasks(frames, size) {
  const n = size * size;
  const out = new Uint8Array(n);
  if (!frames.length) return out;
  for (let i = 0; i < n; i++) {
    let art = 0;
    for (const f of frames) if (f.mask && f.mask[i] & 2) art++;
    if (art * 2 >= frames.length) out[i] |= 2;
  }
  return out;
}

export function subtractBackground(img) {
  const { median: m } = robustStats(img);
  const out = new Float32Array(img.length);
  for (let i = 0; i < img.length; i++) out[i] = img[i] - m;
  return out;
}

/** Preenche NaN com a média dos vizinhos válidos (útil em núcleos saturados). */
export function inpaint(img, size, maxIter = 6) {
  const out = Float32Array.from(img);
  for (let it = 0; it < maxIter; it++) {
    const holes = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (Number.isFinite(out[i])) continue;
        let s = 0, k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if ((dx || dy) && xx >= 0 && yy >= 0 && xx < size && yy < size) {
              const v = out[yy * size + xx];
              if (Number.isFinite(v)) { s += v; k++; }
            }
          }
        }
        if (k >= 2) holes.push([i, s / k]);
      }
    }
    if (!holes.length) break;
    for (const [i, v] of holes) out[i] = v;
  }
  return out;
}

/** Fator de escala fotométrica B→A pela mediana das razões de pixels brilhantes comuns. */
export function fluxScale(a, b, nsigma = 10) {
  const sa = robustStats(a), sb = robustStats(b);
  const ratios = [];
  for (let i = 0; i < a.length; i++) {
    const va = a[i] - sa.median, vb = b[i] - sb.median;
    if (va > nsigma * sa.sigma && vb > nsigma * sb.sigma) ratios.push(va / vb);
  }
  return ratios.length >= 5 ? median(ratios) : 1;
}

/** Imagem diferença B − A, com fundo removido e B normalizada fotometricamente para A. */
export function difference(a, b, { normalize = true } = {}) {
  const A = subtractBackground(a);
  const B = subtractBackground(b);
  const k = normalize ? fluxScale(A, B) : 1;
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = B[i] * k - A[i];
  return { image: out, scale: k };
}

/** Converte imagem em índices 0..254 (255 fica reservado para marcações). */
export function stretch(img, { mode = "asinh", lo = 0.5, hi = 99.7, symmetric = false, limits = null } = {}) {
  const v = limits ? [] : finiteValues(img).sort((x, y) => x - y);
  let vmin = limits ? limits.vmin : percentile(v, lo);
  let vmax = limits ? limits.vmax : percentile(v, hi);
  if (symmetric && !limits) {
    const m = Math.max(Math.abs(percentile(v, 0.5)), Math.abs(percentile(v, 99.5))) || 1;
    vmin = -m;
    vmax = m;
  }
  const span = vmax - vmin || 1;
  const out = new Uint8Array(img.length);
  const soft = 0.05;
  const norm = Math.asinh(1 / soft);
  for (let i = 0; i < img.length; i++) {
    const x = img[i];
    if (!Number.isFinite(x)) { out[i] = symmetric ? 127 : 0; continue; }
    let t = Math.min(1, Math.max(0, (x - vmin) / span));
    if (!symmetric) {
      if (mode === "asinh") t = Math.asinh(t / soft) / norm;
      else if (mode === "log") t = Math.log10(1 + 999 * t) / 3;
      else if (mode === "sqrt") t = Math.sqrt(t);
    }
    out[i] = Math.round(t * 254);
  }
  return { indices: out, vmin, vmax };
}

function lerpStops(stops, t) {
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const f = (t - t0) / (t1 - t0 || 1);
      return c0.map((c, k) => Math.round(c + (c1[k] - c) * f));
    }
  }
  return stops[stops.length - 1][1];
}

const MAPS = {
  cinza: [[0, [0, 0, 0]], [1, [255, 255, 255]]],
  infravermelho: [[0, [0, 0, 4]], [0.25, [87, 16, 110]], [0.5, [188, 55, 84]], [0.75, [249, 142, 9]], [1, [252, 255, 164]]],
  gelo: [[0, [4, 6, 19]], [0.4, [30, 76, 160]], [0.75, [110, 190, 230]], [1, [245, 252, 255]]],
  diferenca: [[0, [33, 102, 172]], [0.5, [247, 247, 247]], [1, [178, 24, 43]]],
};
export const COLORMAPS = Object.keys(MAPS);

/** Paleta de 256 cores: 0..254 do mapa de cores, 255 = cor de marcação (ciano). */
export function palette(name) {
  const stops = MAPS[name] || MAPS.cinza;
  const p = [];
  for (let i = 0; i < 255; i++) p.push(lerpStops(stops, i / 254));
  p.push([0, 255, 200]);
  return p;
}

/** Converte índices em RGBA, invertendo verticalmente (linha 0 = sul fica embaixo). */
export function toRGBA(indices, size, pal) {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = pal[indices[y * size + x]];
      const o = ((size - 1 - y) * size + x) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 255;
    }
  }
  return out;
}
