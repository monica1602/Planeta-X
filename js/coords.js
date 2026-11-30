// Conversões de coordenadas e tempo usadas em todo o site.

const DEG = Math.PI / 180;

function splitParts(str) {
  return str
    .trim()
    .replace(/,/g, ".")
    .replace(/[hHdD°:'′"″ms]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
}

function isSexagesimal(str) {
  return /[hHdD°:'′"″ms]|\d\s+\d/.test(str.trim().replace(/^[+-]/, ""));
}

/** Ascensão reta: aceita graus decimais ("269.45") ou sexagesimal em horas ("17h57m48.5s", "17 57 48,5"). */
export function parseRA(input) {
  const str = String(input ?? "").trim();
  if (!str) return NaN;
  if (!isSexagesimal(str)) {
    const v = Number(str.replace(",", "."));
    return v >= 0 && v < 360 ? v : NaN;
  }
  const [h = NaN, m = 0, s = 0] = splitParts(str);
  if (!(h >= 0 && h < 24 && m >= 0 && m < 60 && s >= 0 && s < 60)) return NaN;
  return (h + m / 60 + s / 3600) * 15;
}

/** Declinação: graus decimais ("-7.245") ou sexagesimal ("-07°14'42,53\"", "-07 14 42.53"). */
export function parseDec(input) {
  const str = String(input ?? "").trim();
  if (!str) return NaN;
  const sign = /^\s*-/.test(str) ? -1 : 1;
  const body = str.replace(/^[+-]\s*/, "");
  let v;
  if (!isSexagesimal(body)) {
    v = Number(body.replace(",", "."));
  } else {
    const [d = NaN, m = 0, s = 0] = splitParts(body);
    if (!(m >= 0 && m < 60 && s >= 0 && s < 60)) return NaN;
    v = d + m / 60 + s / 3600;
  }
  v *= sign;
  return v >= -90 && v <= 90 ? v : NaN;
}

function pad(n, w, dec = 0) {
  const s = n.toFixed(dec);
  const [i, f] = s.split(".");
  return i.padStart(w, "0") + (f ? "," + f : "");
}

export function formatRA(deg, dec = 2) {
  let t = (((deg % 360) + 360) % 360) / 15;
  let h = Math.floor(t);
  let m = Math.floor((t - h) * 60);
  let s = ((t - h) * 60 - m) * 60;
  if (Number(s.toFixed(dec)) >= 60) { s = 0; m += 1; }
  if (m >= 60) { m = 0; h = (h + 1) % 24; }
  return `${pad(h, 2)}h${pad(m, 2)}m${pad(s, 2, dec)}s`;
}

export function formatDec(deg, dec = 1) {
  const sign = deg < 0 ? "−" : "+";
  const a = Math.abs(deg);
  let d = Math.floor(a);
  let m = Math.floor((a - d) * 60);
  let s = ((a - d) * 60 - m) * 60;
  if (Number(s.toFixed(dec)) >= 60) { s = 0; m += 1; }
  if (m >= 60) { m = 0; d += 1; }
  return `${sign}${pad(d, 2)}°${pad(m, 2)}′${pad(s, 2, dec)}″`;
}

/** Separação angular em graus (fórmula de Vincenty, estável para pequenos ângulos). */
export function separation(ra1, dec1, ra2, dec2) {
  const dra = (ra2 - ra1) * DEG;
  const p1 = dec1 * DEG;
  const p2 = dec2 * DEG;
  const num = Math.hypot(Math.cos(p2) * Math.sin(dra), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dra));
  const den = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dra);
  return Math.atan2(num, den) / DEG;
}

export const mjdToJyear = (mjd) => 2000 + (mjd - 51544.5) / 365.25;
export const jyearToMjd = (jy) => (jy - 2000) * 365.25 + 51544.5;

export function mjdToDate(mjd) {
  return new Date((mjd - 40587) * 86400000);
}

export function formatDate(mjd) {
  const d = mjdToDate(mjd);
  return d.toISOString().slice(0, 10).split("-").reverse().join("/");
}

/** Propagação linear por movimento próprio (pmra = μα·cosδ, mas/ano). Adequada para intervalos de poucos anos. */
export function propagate(ra, dec, pmra, pmdec, fromEpoch, toEpoch) {
  const dt = toEpoch - fromEpoch;
  const ddec = ((pmdec || 0) * dt) / 3.6e6;
  const dra = ((pmra || 0) * dt) / 3.6e6 / Math.cos(dec * DEG);
  return { ra: ra + dra, dec: dec + ddec };
}

/**
 * Projeção gnômica (TAN) para a grade dos recortes: norte para cima, leste à esquerda.
 * Retorna coordenadas de pixel (0 = centro do primeiro pixel; linha 0 = sul).
 */
export function worldToGrid(ra, dec, grid) {
  const { ra: ra0, dec: dec0, size, scale } = grid;
  const a = ra * DEG, d = dec * DEG, a0 = ra0 * DEG, d0 = dec0 * DEG;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
  const xi = (Math.cos(d) * Math.sin(a - a0)) / cosc / DEG * 3600;
  const eta = (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc / DEG * 3600;
  const c = (size - 1) / 2;
  return { x: c - xi / scale, y: c + eta / scale };
}

export function gridToWorld(x, y, grid) {
  const { ra: ra0, dec: dec0, size, scale } = grid;
  const c = (size - 1) / 2;
  const xi = (-(x - c) * scale) / 3600 * DEG;
  const eta = ((y - c) * scale) / 3600 * DEG;
  const d0 = dec0 * DEG;
  const rho = Math.hypot(xi, eta);
  if (rho === 0) return { ra: ra0, dec: dec0 };
  const cc = Math.atan(rho);
  const dec = Math.asin(Math.cos(cc) * Math.sin(d0) + (eta * Math.sin(cc) * Math.cos(d0)) / rho);
  const ra = ra0 * DEG + Math.atan2(xi * Math.sin(cc), rho * Math.cos(d0) * Math.cos(cc) - eta * Math.sin(d0) * Math.sin(cc));
  return { ra: ((ra / DEG) % 360 + 360) % 360, dec: dec / DEG };
}

/** Converte um deslocamento na grade (pixels) em movimento próprio (mas/ano). */
export function shiftToPM(dx, dy, scaleArcsec, dtYears) {
  return { pmra: (-dx * scaleArcsec * 1000) / dtYears, pmdec: (dy * scaleArcsec * 1000) / dtYears };
}
