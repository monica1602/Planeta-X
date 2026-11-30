import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRA, parseDec, formatRA, worldToGrid, gridToWorld, separation, propagate } from "../js/coords.js";
import { splitCube, groupEpochs, matchWavelengths } from "../js/data.js";
import { medianStack, inpaint, difference } from "../js/imaging.js";
import { detectSources, matchSources, registration, motionCandidates } from "../js/detect.js";
import { aperture, variability } from "../js/photometry.js";
import { encodeGIF } from "../js/gif.js";
import { encodeState, decodeState, candidatesCSV } from "../js/report.js";

test("coordenadas do desafio (WISE 0855)", () => {
  assert.ok(Math.abs(parseRA("08h55m10,831s") - 133.795129) < 1e-5);
  assert.ok(Math.abs(parseDec("-07°14'42,53\"") + 7.245147) < 1e-5);
  assert.equal(parseRA("133.795"), 133.795);
  assert.ok(Math.abs(parseDec("-7 14 42.53") + 7.245147) < 1e-5);
  assert.ok(Number.isNaN(parseRA("25h")));
  assert.equal(formatRA(133.795129), "08h55m10,83s");
});

test("projeção TAN ida e volta", () => {
  const g = { ra: 269.45, dec: 4.77, size: 51, scale: 6.15 };
  const p = worldToGrid(269.46, 4.78, g);
  const w = gridToWorld(p.x, p.y, g);
  assert.ok(separation(w.ra, w.dec, 269.46, 4.78) * 3600 < 0.01);
  const c = worldToGrid(g.ra, g.dec + 6.15 / 3600, g);
  assert.ok(Math.abs(c.y - 26) < 1e-6 && Math.abs(c.x - 25) < 1e-6);
  const q = propagate(0, 0, 0, 3600000, 2000, 2001);
  assert.ok(Math.abs(q.dec - 1) < 1e-9);
});

function synth(size, stars, noise = 1, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
  const img = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v = 10 + rnd();
    for (const [sx, sy, f] of stars) v += f * Math.exp(-((x - sx) ** 2 + (y - sy) ** 2) / (2 * 0.7 ** 2));
    img[y * size + x] = v;
  }
  return img;
}

test("detecta estrela em movimento e ignora as fixas", () => {
  const fixed = [[10, 10, 300], [40, 12, 250], [12, 40, 280], [38, 38, 260], [25, 8, 200]];
  const a = synth(51, [...fixed, [25, 25, 400]], 1, 3);
  const b = synth(51, [...fixed, [25, 26.2, 400]], 1, 7);
  const dA = detectSources(a, 51, { nsigma: 6 });
  const dB = detectSources(b, 51, { nsigma: 6 });
  const m = matchSources(dA, dB, 2.5);
  const reg = registration(m.pairs);
  const c = motionCandidates(m.pairs, reg, { dtYears: 0.5, minShift: 0.3, minSig: 4 });
  assert.equal(c.length, 1);
  assert.ok(Math.abs(c[0].sy - 1.2) < 0.2);
  assert.ok(c[0].pmdec > 0);
});

test("pilhas, inpaint, diferença e épocas", () => {
  const f1 = Float32Array.from([1, NaN, 3, 4]);
  const f2 = Float32Array.from([3, 2, NaN, 4]);
  assert.deepEqual([...medianStack([f1, f2], 2)], [2, 2, 3, 4]);
  assert.ok([...inpaint(Float32Array.from([1, NaN, 3, 5]), 2)].every(Number.isFinite));
  const d = difference(Float32Array.from([0, 0, 0, 10]), Float32Array.from([0, 0, 0, 10]), { normalize: false });
  assert.ok(Math.max(...d.image.map(Math.abs)) < 1e-6);
  const ep = groupEpochs([{ mjd: 1, wavelength: 1 }, { mjd: 5, wavelength: 1.1 }, { mjd: 200, wavelength: 1.005 }]);
  assert.equal(ep.length, 2);
  const mw = matchWavelengths(ep[0].frames, ep[1].frames, 0.01);
  assert.equal(mw.a.length, 1);
});

test("fotometria e variabilidade", () => {
  const a = synth(51, [[25, 25, 100]], 0.01);
  const b = synth(51, [[25, 25, 200]], 0.01);
  const fa = aperture(a, 51, 25, 25), fb = aperture(b, 51, 25, 25);
  assert.ok(Math.abs(fb.flux / fa.flux - 2) < 0.05);
  const pts = [0, 1, 2].flatMap((i) => [
    { ...fa, wavelength: 1 + i * 0.1, epoch: 0 }, { ...fb, wavelength: 1 + i * 0.1, epoch: 1 },
  ]);
  const v = variability(pts);
  assert.equal(v.verdict, "variação significativa");
  assert.ok(Math.abs(v.dm + 0.75) < 0.05);
});

test("GIF e estado compartilhável", () => {
  const pal = Array.from({ length: 256 }, (_, i) => [i, i, i]);
  const gif = encodeGIF([new Uint8Array(64).fill(3), new Uint8Array(64).map((_, i) => i)], 8, 8, pal, 20);
  assert.equal(String.fromCharCode(...gif.slice(0, 6)), "GIF89a");
  assert.equal(gif[gif.length - 1], 0x3b);
  const s = { t: "barnard", marks: [{ note: "ação ✓" }] };
  assert.deepEqual(decodeState(encodeState(s)), s);
  assert.match(candidatesCSV([]), /^"x_px"/);
});

test("dados reais da Estrela de Barnard: movimento para o norte", () => {
  const meta = JSON.parse(readFileSync(new URL("../data/barnard/meta.json", import.meta.url)));
  const band = "D1";
  const buf = readFileSync(new URL(`../data/barnard/${band}.f32`, import.meta.url));
  const mbuf = readFileSync(new URL(`../data/barnard/${band}.mask`, import.meta.url));
  const frames = splitCube(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), mbuf.buffer.slice(mbuf.byteOffset, mbuf.byteOffset + mbuf.length), 51, meta.bands[band].frames);
  const ep = groupEpochs(frames);
  assert.ok(ep.length >= 2);
  const a = medianStack(ep[0].frames, 51), b = medianStack(ep[1].frames, 51);
  const m = matchSources(detectSources(a, 51, { nsigma: 6 }), detectSources(b, 51, { nsigma: 6 }), 2.5);
  const reg = registration(m.pairs);
  const near = m.pairs.filter((p) => Math.hypot(p.a.x - 25, p.a.y - 25) < 4).sort((p, q) => q.a.flux - p.a.flux);
  assert.ok(near.length >= 1);
  assert.ok(near[0].dy - reg.dy > 0.3, `dy=${near[0].dy - reg.dy}`);
  assert.ok(reg.n >= 5);
});
