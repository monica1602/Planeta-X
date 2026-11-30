// Detecção de fontes, associação entre épocas e identificação de candidatos a movimento.
import { robustStats, inpaint } from "./imaging.js";
import { worldToGrid, propagate, shiftToPM } from "./coords.js";

/**
 * Detecta fontes pontuais: máximos locais acima de fundo + nsigma·σ.
 * Centroide por momentos de primeira ordem numa caixa 5×5 (fundo removido).
 */
export function detectSources(img, size, { nsigma = 5, mask = null, edge = 3, aperture = 2.5 } = {}) {
  const filled = inpaint(img, size);
  const { median: bg, sigma } = robustStats(img);
  const thr = bg + nsigma * sigma;
  const at = (x, y) => filled[y * size + x];
  const sources = [];
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const v = at(x, y);
      if (!(v > thr)) continue;
      let peak = true;
      for (let dy = -1; dy <= 1 && peak; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy) && !(at(x + dx, y + dy) < v || ((dy > 0 || (dy === 0 && dx > 0)) && at(x + dx, y + dy) === v))) {
            peak = false;
            break;
          }
        }
      }
      if (!peak) continue;
      let sw = 0, sx = 0, sy = 0, flux = 0, npix = 0, nan = 0, art = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
          const i = yy * size + xx;
          const w = Math.max(0, filled[i] - bg);
          sw += w; sx += w * xx; sy += w * yy;
          if (dx * dx + dy * dy <= aperture * aperture) {
            flux += filled[i] - bg;
            npix++;
            if (!Number.isFinite(img[i])) nan++;
            if (mask && mask[i] & 2) art++;
          }
        }
      }
      if (sw <= 0) continue;
      const cx = sx / sw, cy = sy / sw;
      const snr = flux / (sigma * Math.sqrt(npix));
      sources.push({
        x: cx, y: cy, peak: v - bg, flux, snr,
        saturated: nan > 0,
        artifactFrac: npix ? art / npix : 0,
        edge: Math.min(cx, cy, size - 1 - cx, size - 1 - cy) < edge,
      });
    }
  }
  sources.sort((a, b) => b.flux - a.flux);
  return mergeSaturated(sources, img, filled, size, bg);
}

/**
 * Estrelas saturadas têm o núcleo sem dados (NaN) e, após o preenchimento, geram
 * vários máximos falsos. Cada região contígua de ≥ 3 pixels sem dados vira uma
 * única fonte saturada, centrada no centroide da região mais as asas (r = 4 px).
 */
function mergeSaturated(sources, img, filled, size, bg) {
  const label = new Int32Array(size * size).fill(-1);
  const comps = [];
  for (let i = 0; i < size * size; i++) {
    if (Number.isFinite(img[i]) || label[i] >= 0) continue;
    const stack = [i], pix = [];
    label[i] = comps.length;
    while (stack.length) {
      const j = stack.pop();
      pix.push(j);
      const x = j % size, y = (j / size) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy, k = yy * size + xx;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size || label[k] >= 0 || Number.isFinite(img[k])) continue;
        label[k] = comps.length;
        stack.push(k);
      }
    }
    comps.push(pix);
  }
  let top = 0;
  for (const v of filled) if (v > top) top = v;
  const out = [...sources];
  for (const pix of comps) {
    if (pix.length < 3) continue;
    let cx = 0, cy = 0;
    for (const j of pix) { cx += j % size; cy += (j / size) | 0; }
    cx /= pix.length; cy /= pix.length;
    const rad = Math.sqrt(pix.length / Math.PI) + 2.5;
    const absorbed = out.filter((o) => Math.hypot(o.x - cx, o.y - cy) < rad);
    if (!absorbed.length) continue;
    let sw = 0, sx = 0, sy = 0;
    const x0 = Math.round(cx), y0 = Math.round(cy), R = Math.ceil(rad) + 1;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const xx = x0 + dx, yy = y0 + dy;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size || dx * dx + dy * dy > R * R) continue;
        const i = yy * size + xx;
        const w = Number.isFinite(img[i]) ? Math.max(0, filled[i] - bg) : top - bg;
        sw += w; sx += w * xx; sy += w * yy;
      }
    }
    const best = absorbed[0];
    for (const o of absorbed) out.splice(out.indexOf(o), 1);
    out.push({ ...best, x: sx / sw, y: sy / sw, flux: Math.max(...absorbed.map((o) => o.flux)), snr: Math.max(...absorbed.map((o) => o.snr)), saturated: true, merged: absorbed.length, satPixels: pix.length });
  }
  return out.sort((a, b) => b.flux - a.flux);
}

/** Associação mútua por vizinho mais próximo entre duas listas de fontes. */
export function matchSources(a, b, maxDist = 2.5) {
  const nearest = (s, list) => {
    let best = -1, bd = Infinity;
    list.forEach((t, j) => {
      const d = Math.hypot(t.x - s.x, t.y - s.y);
      if (d < bd) { bd = d; best = j; }
    });
    return [best, bd];
  };
  const pairs = [];
  const usedB = new Set();
  a.forEach((s, i) => {
    const [j, d] = nearest(s, b);
    if (j < 0 || d > maxDist) return;
    const [back] = nearest(b[j], a);
    if (back === i && !usedB.has(j)) {
      usedB.add(j);
      pairs.push({ a: s, b: b[j], dx: b[j].x - s.x, dy: b[j].y - s.y, dist: d });
    }
  });
  const matchedA = new Set(pairs.map((p) => p.a));
  return {
    pairs,
    onlyA: a.filter((s) => !matchedA.has(s)),
    onlyB: b.filter((_, j) => !usedB.has(j)),
  };
}

const med = (v) => {
  if (!v.length) return 0;
  const s = [...v].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Registro residual entre épocas: mediana dos deslocamentos das fontes brilhantes
 * (a maioria das estrelas de fundo praticamente não se move) e sua dispersão robusta.
 */
export function registration(pairs, minSnr = 10) {
  const good = pairs.filter((p) => p.a.snr >= minSnr && p.b.snr >= minSnr && !p.a.saturated && !p.b.saturated);
  const use = good.length >= 3 ? good : pairs;
  const dx = med(use.map((p) => p.dx));
  const dy = med(use.map((p) => p.dy));
  const res = use.map((p) => Math.hypot(p.dx - dx, p.dy - dy));
  const scatter = Math.max(0.05, 1.4826 * med(res));
  return { dx, dy, scatter, n: use.length };
}

/** Incerteza de posição de uma fonte (px): ~ FWHM / (2,35·SNR), com piso pela dispersão do registro. */
function posError(s, fwhmPx, floor) {
  return Math.hypot(fwhmPx / (2.35 * Math.max(s.snr, 1)), floor);
}

/**
 * Identifica fontes cujo deslocamento entre épocas excede o ruído astrométrico.
 * Retorna candidatos com significância, movimento próprio medido e confiabilidade (0–100).
 */
export function motionCandidates(pairs, reg, { dtYears, scale = 6.15, fwhmPx = 1.5, minShift = 0.3, minSig = 3 } = {}) {
  return pairs
    .map((p) => {
      const sx = p.dx - reg.dx;
      const sy = p.dy - reg.dy;
      const shift = Math.hypot(sx, sy);
      const err = Math.hypot(posError(p.a, fwhmPx, reg.scatter / Math.SQRT2), posError(p.b, fwhmPx, reg.scatter / Math.SQRT2));
      const sig = shift / err;
      const pm = shiftToPM(sx, sy, scale, dtYears);
      return { ...p, x: p.a.x, y: p.a.y, sx, sy, shift, err, sig, pmra: pm.pmra, pmdec: pm.pmdec, pmTotal: Math.hypot(pm.pmra, pm.pmdec) };
    })
    .filter((c) => c.shift >= minShift && c.sig >= minSig)
    .map((c) => ({ ...c, ...reliability(c) }))
    .sort((a, b) => b.score - a.score);
}

/** Índice de confiabilidade heurístico e transparente (não é probabilidade de descoberta). */
export function reliability(c) {
  const reasons = [];
  let score = 0;
  score += Math.min(35, 7 * c.sig);
  score += Math.min(25, 25 * Math.log10(Math.max(1, Math.min(c.a.snr, c.b.snr))) / 2);
  score += 20;
  if (c.a.saturated || c.b.saturated) { score -= 15; reasons.push("núcleo saturado"); }
  if (c.a.edge || c.b.edge) { score -= 15; reasons.push("perto da borda"); }
  const art = Math.max(c.a.artifactFrac, c.b.artifactFrac);
  if (art > 0) { score -= 30 * art; reasons.push("pixels marcados como artefato"); }
  if (Math.min(c.a.snr, c.b.snr) < 8) { score -= 10; reasons.push("SNR baixo"); }
  if (c.ghost) { score -= 35; reasons.push("move-se igual à estrela brilhante vizinha (possível fantasma ou contaminação do halo)"); }
  if (c.bands) {
    score += c.bands.consistent >= 2 ? 20 : c.bands.consistent === 1 ? 5 : -10;
    reasons.push(`${c.bands.consistent}/${c.bands.tested} bandas consistentes`);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const level = score >= 70 ? "Alta" : score >= 45 ? "Média" : "Baixa";
  return { score, level, reasons };
}

/** Posições de catálogo (propagadas por movimento próprio) na grade, para uma época. */
export function catalogOnGrid(catalog, epoch, grid) {
  return catalog.map((s) => {
    const p = propagate(s.ra, s.dec, s.pmra, s.pmdec, s.epoch, epoch);
    return { ...s, ...worldToGrid(p.ra, p.dec, grid) };
  });
}

/** Associa uma posição da grade à fonte de catálogo mais próxima (raio em px). */
export function crossmatch(x, y, catOnGrid, radius = 1.5) {
  let best = null, bd = radius;
  for (const s of catOnGrid) {
    const d = Math.hypot(s.x - x, s.y - y);
    if (d <= bd) { bd = d; best = { ...s, dist: d }; }
  }
  return best;
}

/** Compara movimento medido com o de catálogo: consistente se a diferença ≤ 3σ. */
export function compareWithCatalog(c, cat, dtYears, scale = 6.15) {
  if (!cat || cat.pmra == null || cat.pmdec == null) return { status: "sem movimento de catálogo" };
  // Piso sistemático: 0,1 px de astrometria residual e 0,3 px extra para núcleos saturados.
  const sat = c.a?.saturated || c.b?.saturated;
  const errPx = Math.hypot(c.err, 0.1, sat ? 0.3 : 0);
  const errPm = (errPx * scale * 1000) / dtYears;
  const diff = Math.hypot(c.pmra - cat.pmra, c.pmdec - cat.pmdec);
  const status = diff <= 3 * errPm ? "consistente" : diff <= 5 * errPm ? "marginal" : "inconsistente";
  return { status, diff, errPm };
}

/**
 * Marca candidatos que se deslocam igual a uma fonte saturada muito mais brilhante
 * a menos de `radius` px: fantasmas ópticos e o halo de estrelas brilhantes
 * acompanham o movimento delas e imitam objetos móveis.
 */
export function flagGhosts(cands, radius = 15) {
  for (const c of cands) {
    c.ghost = cands.some((s) => s !== c && (s.a.saturated || s.b.saturated) && s.a.flux > 5 * c.a.flux &&
      Math.hypot(s.a.x - c.a.x, s.a.y - c.a.y) < radius &&
      Math.hypot(s.sx - c.sx, s.sy - c.sy) <= 3 * Math.max(c.err, s.err, 0.1));
    Object.assign(c, reliability(c));
  }
  return cands.sort((a, b) => b.score - a.score);
}
