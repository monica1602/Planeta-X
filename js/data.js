// Carregamento dos dados preparados pelo pipeline e organização em épocas.
import { mjdToJyear } from "./coords.js";

const cache = new Map();

export async function loadIndex(base = "data") {
  const r = await fetch(`${base}/targets.json`);
  if (!r.ok) throw new Error("Não foi possível carregar a lista de alvos.");
  return r.json();
}

export async function loadMeta(id, base = "data") {
  const key = `${base}/${id}/meta`;
  if (!cache.has(key)) {
    cache.set(key, fetch(`${base}/${id}/meta.json`).then((r) => {
      if (!r.ok) throw new Error(`Metadados de ${id} indisponíveis.`);
      return r.json();
    }));
  }
  return cache.get(key);
}

export async function loadCube(id, band, meta, base = "data") {
  const key = `${base}/${id}/${band}`;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      const [fr, mr] = await Promise.all([fetch(`${base}/${id}/${band}.f32`), fetch(`${base}/${id}/${band}.mask`)]);
      if (!fr.ok || !mr.ok) throw new Error(`Imagens ${band} de ${id} indisponíveis.`);
      const buf = await fr.arrayBuffer();
      const mbuf = await mr.arrayBuffer();
      // Quadros sem comprimento de onda válido no alvo (fora do mapa espectral) são descartados.
      return splitCube(buf, mbuf, meta.grid.size, meta.bands[band].frames).filter((f) => Number.isFinite(f.wavelength));
    })());
  }
  return cache.get(key);
}

export function splitCube(buf, mbuf, size, framesMeta) {
  const n = size * size;
  const all = new Float32Array(buf);
  const masks = new Uint8Array(mbuf);
  if (all.length !== n * framesMeta.length) throw new Error("Tamanho do cubo incompatível com os metadados.");
  return framesMeta.map((m, i) => ({
    ...m,
    index: i,
    jyear: mjdToJyear(m.mjd),
    data: all.subarray(i * n, (i + 1) * n),
    mask: masks.subarray(i * n, (i + 1) * n),
  }));
}

/** Agrupa observações em épocas separadas por lacunas maiores que gapDays. */
export function groupEpochs(frames, gapDays = 30) {
  const sorted = [...frames].sort((a, b) => a.mjd - b.mjd);
  const epochs = [];
  for (const f of sorted) {
    const last = epochs[epochs.length - 1];
    if (last && f.mjd - last.mjdEnd <= gapDays) {
      last.frames.push(f);
      last.mjdEnd = f.mjd;
    } else {
      epochs.push({ frames: [f], mjdStart: f.mjd, mjdEnd: f.mjd });
    }
  }
  return epochs.map((e, i) => {
    const w = e.frames.map((f) => f.wavelength);
    const mjd = e.frames.reduce((s, f) => s + f.mjd, 0) / e.frames.length;
    return { ...e, id: i, label: `Época ${i + 1}`, mjd, jyear: mjdToJyear(mjd), wmin: Math.min(...w), wmax: Math.max(...w) };
  });
}

/**
 * Seleciona, em duas épocas, apenas os quadros com comprimentos de onda equivalentes
 * (|Δλ| ≤ tol·λ), para que a comparação não confunda cor/espectro com variação real.
 */
export function matchWavelengths(framesA, framesB, tol = 0.01) {
  const a = new Set();
  const b = new Set();
  for (const fa of framesA) {
    for (const fb of framesB) {
      if (Math.abs(fa.wavelength - fb.wavelength) <= tol * fa.wavelength) {
        a.add(fa);
        b.add(fb);
      }
    }
  }
  return { a: [...a], b: [...b] };
}
