// Fotometria de abertura e análise de variabilidade com comparação de comprimentos de onda equivalentes.
import { inpaint } from "./imaging.js";

export const PIXEL_SR = (6.15 / 206264.806) ** 2;

/** Fotometria de abertura em MJy/sr → µJy. Anel de fundo entre rIn e rOut. */
export function aperture(img, size, x, y, { r = 2.5, rIn = 5, rOut = 8, pixelSr = PIXEL_SR } = {}) {
  let sum = 0, n = 0, nan = 0;
  const ring = [];
  const x0 = Math.floor(x - rOut), x1 = Math.ceil(x + rOut);
  const y0 = Math.floor(y - rOut), y1 = Math.ceil(y + rOut);
  for (let yy = Math.max(0, y0); yy <= Math.min(size - 1, y1); yy++) {
    for (let xx = Math.max(0, x0); xx <= Math.min(size - 1, x1); xx++) {
      const d = Math.hypot(xx - x, yy - y);
      const v = img[yy * size + xx];
      if (d <= r) {
        n++;
        if (Number.isFinite(v)) sum += v;
        else nan++;
      } else if (d >= rIn && d <= rOut && Number.isFinite(v)) ring.push(v);
    }
  }
  ring.sort((a, b) => a - b);
  const bg = ring.length ? ring[ring.length >> 1] : 0;
  const mad = ring.length ? ring.map((v) => Math.abs(v - bg)).sort((a, b) => a - b)[ring.length >> 1] * 1.4826 : 0;
  const good = n - nan;
  const flux = (sum - bg * good) * pixelSr * 1e12;
  const err = mad * Math.sqrt(good) * pixelSr * 1e12;
  return { flux, err, saturated: nan > 0, npix: n };
}

export const abMag = (uJy) => (uJy > 0 ? 23.9 - 2.5 * Math.log10(uJy) : NaN);

/** Recentraliza em torno de (x, y) num raio de busca (px). */
export function recenter(img, size, x, y, search = 1.5) {
  const f = inpaint(img, size);
  let sw = 0, sx = 0, sy = 0;
  const vals = [];
  for (let yy = Math.floor(y - 3); yy <= Math.ceil(y + 3); yy++)
    for (let xx = Math.floor(x - 3); xx <= Math.ceil(x + 3); xx++)
      if (xx >= 0 && yy >= 0 && xx < size && yy < size) vals.push(f[yy * size + xx]);
  vals.sort((a, b) => a - b);
  const bg = vals.length ? vals[Math.floor(vals.length * 0.25)] : 0;
  for (let yy = Math.floor(y - 2); yy <= Math.ceil(y + 2); yy++) {
    for (let xx = Math.floor(x - 2); xx <= Math.ceil(x + 2); xx++) {
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const w = Math.max(0, f[yy * size + xx] - bg);
      sw += w; sx += w * xx; sy += w * yy;
    }
  }
  if (sw <= 0) return { x, y };
  const nx = sx / sw, ny = sy / sw;
  return Math.hypot(nx - x, ny - y) <= search ? { x: nx, y: ny } : { x, y };
}

/**
 * Teste de variabilidade: compara pares de quadros de épocas diferentes com |Δλ| ≤ tol·λ.
 * Retorna Δmag mediana, significância e veredito cauteloso.
 */
export function variability(points, { tol = 0.01, minPairs = 2 } = {}) {
  const ok = points.filter((p) => !p.saturated && p.flux > 0 && Number.isFinite(p.flux));
  const pairs = [];
  for (const a of ok) {
    for (const b of ok) {
      if (a.epoch >= b.epoch) continue;
      if (Math.abs(a.wavelength - b.wavelength) > tol * a.wavelength) continue;
      const dm = -2.5 * Math.log10(b.flux / a.flux);
      const e = (2.5 / Math.LN10) * Math.hypot(a.err / a.flux, b.err / b.flux);
      pairs.push({ a, b, dm, e });
    }
  }
  const nSat = points.length - ok.length;
  if (pairs.length < minPairs) {
    return { verdict: "inconclusivo", pairs, nSat, text: nSat ? "Poucos pares de comprimento de onda equivalente; parte dos quadros tem núcleo saturado." : "Poucos pares de comprimento de onda equivalente entre épocas." };
  }
  const dms = pairs.map((p) => p.dm).sort((x, y) => x - y);
  const dm = dms[dms.length >> 1];
  const spread = 1.4826 * dms.map((v) => Math.abs(v - dm)).sort((x, y) => x - y)[dms.length >> 1];
  const err = Math.max(Math.hypot(...pairs.map((p) => p.e)) / pairs.length, spread / Math.sqrt(pairs.length), 0.01);
  const sig = Math.abs(dm) / err;
  const verdict = Math.abs(dm) >= 0.1 && sig >= 5 ? "variação significativa" : Math.abs(dm) >= 0.05 && sig >= 3 ? "possível variação" : "sem variação detectada";
  return { verdict, dm, err, sig, pairs, nSat, text: `Δmag mediana = ${dm.toFixed(3)} ± ${err.toFixed(3)} (${pairs.length} pares, ${sig.toFixed(1)}σ).` };
}
