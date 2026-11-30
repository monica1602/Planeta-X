// Interface do SPHEREx Motion Explorer.
import { parseRA, parseDec, formatRA, formatDec, separation, formatDate, propagate, worldToGrid, gridToWorld, mjdToJyear } from "./coords.js";
import { loadIndex, loadMeta, loadCube, groupEpochs, matchWavelengths } from "./data.js";
import { medianStack, combineMasks, difference, stretch, palette, toRGBA, COLORMAPS, inpaint } from "./imaging.js";
import { detectSources, matchSources, registration, motionCandidates, reliability, catalogOnGrid, crossmatch, compareWithCatalog, flagGhosts } from "./detect.js";
import { aperture, recenter, abMag, variability } from "./photometry.js";
import { encodeGIF, upscaleIndexed } from "./gif.js";
import { scatterPlot } from "./plot.js";
import { buildReportHTML, candidatesCSV, encodeState, decodeState, download, escapeHtml } from "./report.js";
import { initSky } from "./sky.js";

const $ = (id) => document.getElementById(id);
const EPOCH_COLORS = ["#4fc3ff", "#ff6b3d", "#4cd28a", "#f2c14e", "#c78bff", "#ff8fc7"];
const S = 8; // pixels de tela por pixel SPHEREx no canvas (51 × 8 = 408)

const state = {
  index: [], meta: null, targetId: null, band: null, frames: [], epochs: [],
  epA: 0, epB: 1, mode: "lado", source: "epocas", frameIdx: 0, playing: false, timer: null,
  stacks: null, cands: [], detRun: null, targetMeasure: null, varResult: null, selected: null,
  marks: [], pendingMark: null, sky: null,
};

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace(".", ",") : "—");
const grid = () => ({ ra: state.meta.center.ra, dec: state.meta.center.dec, size: state.meta.grid.size, scale: state.meta.grid.scale_arcsec });

function msg(el, text, erro = false) {
  el.textContent = text;
  el.classList.toggle("erro", erro);
}

// ---------- Etapa 1: coordenadas e mapa ----------
function renderTargets() {
  $("alvos").innerHTML = "";
  for (const t of state.index) {
    const b = document.createElement("button");
    b.className = "alvo" + (t.id === state.targetId ? " ativo" : "");
    b.innerHTML = `<b>${escapeHtml(t.name)}</b><span>${escapeHtml(t.kind)}</span><span>${formatRA(t.ra, 1)} ${formatDec(t.dec, 0)} · ${t.n_frames} imagens</span>`;
    b.addEventListener("click", () => selectTarget(t.id, { scroll: true }));
    $("alvos").append(b);
  }
}

async function resolveName() {
  const name = $("in-nome").value.trim();
  if (!name) return;
  msg($("coord-msg"), "Consultando Sesame (CDS)…");
  try {
    const r = await fetch(`https://cds.unistra.fr/cgi-bin/nph-sesame/-oxp/SNV?${encodeURIComponent(name)}`);
    const xml = new DOMParser().parseFromString(await r.text(), "text/xml");
    const ra = parseFloat(xml.querySelector("jradeg")?.textContent);
    const dec = parseFloat(xml.querySelector("jdedeg")?.textContent);
    if (!Number.isFinite(ra)) throw new Error("não encontrado");
    $("in-ra").value = ra.toFixed(6);
    $("in-dec").value = dec.toFixed(6);
    msg($("coord-msg"), `${name}: ${formatRA(ra)} ${formatDec(dec)} (J2000, época do catálogo). Objetos com grande movimento próprio podem estar deslocados hoje.`);
    gotoCoords();
  } catch (e) {
    msg($("coord-msg"), `Não foi possível resolver “${name}”. Verifique o nome ou digite AR/Dec.`, true);
  }
}

function readCoords() {
  const ra = parseRA($("in-ra").value);
  const dec = parseDec($("in-dec").value);
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) {
    msg($("coord-msg"), "Coordenadas inválidas. Exemplos: AR 08h55m10,831s ou 133.795; Dec -07°14'42,53\" ou -7.245.", true);
    return null;
  }
  return { ra, dec };
}

function gotoCoords() {
  const c = readCoords();
  if (!c) return;
  state.sky?.goto(c.ra, c.dec, Number($("in-fov").value) / 60);
  msg($("coord-msg"), `Centro: ${formatRA(c.ra)} ${formatDec(c.dec)}.`);
}

function exploreRegion() {
  const c = readCoords();
  if (!c) return;
  let best = null;
  for (const t of state.index) {
    const d = separation(c.ra, c.dec, t.ra, t.dec) * 60;
    if (!best || d < best.d) best = { t, d };
  }
  const box = $("regiao-livre");
  if (best && best.d < 3) {
    box.classList.add("oculto");
    selectTarget(best.t.id, { scroll: true });
    return;
  }
  const r = 0.002;
  const sia = `https://irsa.ipac.caltech.edu/SIA?COLLECTION=spherex_dr1&POS=circle+${c.ra.toFixed(5)}+${c.dec.toFixed(5)}+${r}&RESPONSEFORMAT=HTML`;
  const id = `regiao-${c.ra.toFixed(2)}-${c.dec.toFixed(2)}`.replace(/\./g, "p");
  box.classList.remove("oculto");
  box.innerHTML = `<h3>Região sem recortes pré-processados</h3>
  <p>O mapa ao lado já mostra a imagem SPHEREx (HiPS) desta região. Para comparar épocas aqui, liste as observações e gere os recortes alinhados:</p>
  <p><a href="${sia}" target="_blank" rel="noopener">Listar observações SPHEREx DR1 nesta posição (IRSA SIA)</a></p>
  <pre>python pipeline/build_targets.py --custom ${id} ${c.ra.toFixed(6)} ${c.dec.toFixed(6)} "Minha região"</pre>
  <p class="nota">O serviço da IRSA não permite consultas diretas pelo navegador (CORS); por isso o pipeline Python prepara os dados. Alvo preparado mais próximo: ${best ? `${escapeHtml(best.t.name)} (${fmt(best.d / 60, 1)}°)` : "—"}.</p>`;
}

// ---------- Etapa 2: alvo, bandas e observações ----------
async function selectTarget(id, { band, scroll = false, epA, epB } = {}) {
  const token = (state.loadToken = (state.loadToken || 0) + 1);
  state.targetId = id;
  renderTargets();
  $("info-alvo").textContent = "Carregando…";
  const meta = await loadMeta(id);
  if (token !== state.loadToken) return;
  state.meta = meta;
  state.marks = loadMarks(id);
  state.cands = [];
  state.detRun = null;
  state.targetMeasure = null;
  state.selected = null;
  const ref = meta.reference;
  $("in-ra").value = formatRA(meta.center.ra);
  $("in-dec").value = formatDec(meta.center.dec).replace("−", "-");
  state.sky?.goto(meta.center.ra, meta.center.dec, 0.25);
  state.sky?.showField(meta.center.ra, meta.center.dec, (meta.grid.size * meta.grid.scale_arcsec) / 3600);
  const pmTot = Math.hypot(ref.pmra, ref.pmdec);
  $("info-alvo").innerHTML = `<div class="duas"><div><h3>${escapeHtml(meta.name)}</h3><p>${escapeHtml(meta.kind)}</p><p><b>Objetivo do teste:</b> ${escapeHtml(meta.goal)}</p><p><b>Bandas sugeridas:</b> ${escapeHtml(meta.bands_hint)}</p></div>
  <dl class="kv"><dt>Centro da grade</dt><dd>${formatRA(meta.center.ra)} ${formatDec(meta.center.dec)} (época ${meta.center.epoch})</dd>
  <dt>Referência</dt><dd>${escapeHtml(ref.source)} ${ref.mag ? "· " + escapeHtml(ref.mag) : ""}</dd>
  <dt>Movimento próprio</dt><dd>μα* = ${fmt(ref.pmra, 1)}, μδ = ${fmt(ref.pmdec, 1)} mas/ano (total ${fmt(pmTot / 1000, 2)}″/ano = ${fmt(pmTot / 1000 / meta.grid.scale_arcsec, 2)} px/ano)</dd>
  <dt>Paralaxe</dt><dd>${ref.parallax ? fmt(ref.parallax, 1) + " mas" : "—"}</dd>
  <dt>Imagens SPHEREx</dt><dd>${meta.n_frames_total} no SIA (${meta.collection}); ${Object.values(meta.bands).reduce((s, b) => s + b.frames.length, 0)} recortes preparados</dd>
  <dt>Fontes de catálogo</dt><dd>${meta.catalog.length} (Gaia DR3 + CatWISE2020)</dd></dl></div>`;
  const sel = $("sel-band");
  sel.innerHTML = "";
  for (const [b, info] of Object.entries(meta.bands)) {
    const o = document.createElement("option");
    o.value = b;
    o.textContent = `${b} · ${fmt(info.em_min, 2)}–${fmt(info.em_max, 2)} µm · ${info.frames.length} imagens`;
    sel.append(o);
  }
  const hint = (meta.bands_hint.match(/D\d/) || [])[0];
  sel.value = band && meta.bands[band] ? band : hint && meta.bands[hint] ? hint : Object.keys(meta.bands)[0];
  await selectBand(sel.value, { epA, epB });
  renderMarks();
  if (scroll) $("etapa2").scrollIntoView();
}

async function selectBand(band, { epA, epB } = {}) {
  state.band = band;
  state.frames = await loadCube(state.targetId, band, state.meta);
  state.epochs = groupEpochs(state.frames);
  state.epA = Number.isInteger(epA) && epA < state.epochs.length ? epA : 0;
  state.epB = Number.isInteger(epB) && epB < state.epochs.length ? epB : Math.min(1, state.epochs.length - 1);
  state.cands = [];
  state.detRun = null;
  const info = state.meta.bands[band];
  $("band-info").textContent = `${info.n_available} imagens desta banda no arquivo; ${info.frames.length} recortes preparados (amostra distribuída no tempo).`;
  renderEpochs();
  renderObsTable();
  fillEpochSelects();
  rebuildStacks();
  runPhotometry();
  $("det-resumo").textContent = "Execute a detecção para comparar as épocas A e B.";
  $("tab-cand").tBodies[0].innerHTML = "";
  $("alvo-medida").classList.add("oculto");
}

function renderEpochs() {
  const box = $("lista-epocas");
  box.innerHTML = "";
  state.epochs.forEach((e, i) => {
    const d = document.createElement("div");
    d.className = "epoca";
    d.style.borderColor = EPOCH_COLORS[i % EPOCH_COLORS.length];
    d.innerHTML = `<span><b>${e.label}</b> ${formatDate(e.mjdStart)} – ${formatDate(e.mjdEnd)}</span><span>${e.frames.length} quadros · λ ${fmt(e.wmin, 2)}–${fmt(e.wmax, 2)} µm</span>`;
    box.append(d);
  });
  if (state.epochs.length < 2) box.insertAdjacentHTML("beforeend", `<p class="msg erro">Só há uma época nesta banda; a comparação temporal fica limitada.</p>`);
  scatterPlot($("plot-timeline"), state.epochs.map((e, i) => ({
    name: e.label, color: EPOCH_COLORS[i % EPOCH_COLORS.length],
    points: e.frames.map((f) => ({ x: f.jyear, y: f.wavelength, title: `${f.obs_id} · ${formatDate(f.mjd)} · ${fmt(f.wavelength, 3)} µm` })),
  })), { xLabel: "Data (ano)", yLabel: "λ no alvo (µm)", xFormat: (v) => v.toFixed(2) });
}

function renderObsTable() {
  const tb = $("tab-obs").tBodies[0];
  tb.innerHTML = state.frames.map((f, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(f.obs_id)}</td><td>${escapeHtml((f.date || "").replace("T", " ").slice(0, 19))}</td><td>${fmt(f.wavelength, 3)} µm</td><td>${fmt(f.bandwidth, 3)} µm</td><td>${fmt(f.psf_fwhm, 1)}″</td><td>${fmt(100 * f.frac_bad, 0)}%</td><td><a href="${escapeHtml(f.url)}" rel="noopener">baixar</a></td></tr>`).join("");
}

function fillEpochSelects() {
  for (const [id, val] of [["sel-epA", state.epA], ["sel-epB", state.epB]]) {
    const s = $(id);
    s.innerHTML = state.epochs.map((e, i) => `<option value="${i}">${e.label} (${formatDate(e.mjd)})</option>`).join("");
    s.value = String(val);
  }
}

// ---------- Etapa 3: comparação temporal ----------
function framesForComparison() {
  const A = state.epochs[state.epA]?.frames || [];
  const B = state.epochs[state.epB]?.frames || [];
  if ($("chk-wave").checked && state.epA !== state.epB) {
    const m = matchWavelengths(A, B, 0.01);
    if (m.a.length && m.b.length) return { A: m.a, B: m.b, matched: true };
    return { A, B, matched: false, noMatch: true };
  }
  return { A, B, matched: false };
}

function invalidateDetection() {
  if (!state.detRun && !state.cands.length) return;
  state.detRun = null;
  state.cands = [];
  state.targetMeasure = null;
  $("det-resumo").innerHTML = `<p class="nota">A comparação mudou; rode a detecção novamente.</p>`;
  $("alvo-medida").classList.add("oculto");
  renderCandidates();
}

function rebuildStacks() {
  if (!state.epochs.length) return;
  const n = state.meta.grid.size;
  const { A, B, matched, noMatch } = framesForComparison();
  invalidateDetection();
  const a = medianStack(A, n);
  const b = medianStack(B, n);
  const diff = difference(inpaint(a, n), inpaint(b, n), { normalize: $("chk-norm").checked });
  state.stacks = { A, B, a, b, diff: diff.image, scale: diff.scale, matched, noMatch, maskA: combineMasks(A, n), maskB: combineMasks(B, n) };
  $("rng-frame").max = String(animationItems().length - 1);
  state.frameIdx = Math.min(state.frameIdx, animationItems().length - 1);
  render();
}

function animationItems() {
  const n = state.meta.grid.size;
  if ($("sel-fonte").value === "quadros") {
    return state.frames.map((f) => ({ data: f.data, label: `${formatDate(f.mjd)} · ${fmt(f.wavelength, 3)} µm · ${f.obs_id}`, epoch: f.jyear }));
  }
  return state.epochs.map((e, i) => ({
    data: i === state.epA ? state.stacks.a : i === state.epB ? state.stacks.b : medianStack(e.frames, n),
    label: `${e.label} · ${formatDate(e.mjd)} · pilha de ${i === state.epA ? state.stacks.A.length : i === state.epB ? state.stacks.B.length : e.frames.length} quadros`,
    epoch: e.jyear,
  }));
}

function drawImage(canvas, img, { symmetric = false, limits = null, cmap } = {}) {
  const n = state.meta.grid.size;
  const st = stretch(img, { mode: $("sel-stretch").value, symmetric, limits });
  const pal = palette(cmap || (symmetric ? "diferenca" : $("sel-cmap").value));
  const off = new OffscreenCanvasLike(n);
  off.ctx.putImageData(new ImageData(toRGBA(st.indices, n, pal), n, n), 0, 0);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off.canvas, 0, 0, n * S, n * S);
  return st;
}

class OffscreenCanvasLike {
  constructor(n) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = n;
    this.canvas.height = n;
    this.ctx = this.canvas.getContext("2d");
  }
}

const toCanvas = (x, y) => [(x + 0.5) * S, (state.meta.grid.size - 1 - y + 0.5) * S];

function drawOverlays(canvas, epoch) {
  const ctx = canvas.getContext("2d");
  const g = grid();
  ctx.lineWidth = 2;
  if ($("ov-cat").checked) {
    ctx.strokeStyle = "rgba(255,230,90,.8)";
    for (const s of catalogOnGrid(state.meta.catalog, epoch, g)) {
      const [cx, cy] = toCanvas(s.x, s.y);
      ctx.strokeRect(cx - 7, cy - 7, 14, 14);
    }
  }
  if ($("ov-alvo").checked && state.meta.catalog) {
    const ref = state.meta.reference;
    const p = propagate(ref.ra, ref.dec, ref.pmra, ref.pmdec, ref.epoch, epoch);
    const q = worldToGrid(p.ra, p.dec, g);
    const [cx, cy] = toCanvas(q.x, q.y);
    ctx.strokeStyle = "#00ffc8";
    ctx.beginPath();
    for (const [a, b] of [[-22, -10], [10, 22]]) {
      ctx.moveTo(cx + a, cy); ctx.lineTo(cx + b, cy);
      ctx.moveTo(cx, cy + a); ctx.lineTo(cx, cy + b);
    }
    ctx.stroke();
  }
  if ($("ov-det").checked && state.cands.length) {
    state.cands.forEach((c, i) => {
      const [ax, ay] = toCanvas(c.a.x, c.a.y);
      const [bx, by] = toCanvas(c.b.x, c.b.y);
      ctx.strokeStyle = c.level === "Alta" ? "#4cd28a" : c.level === "Média" ? "#f2c14e" : "#ff6b6b";
      ctx.beginPath(); ctx.arc(ax, ay, 14, 0, 2 * Math.PI); ctx.stroke();
      const k = 6;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + (bx - ax) * k, ay + (by - ay) * k); ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = "bold 13px system-ui";
      ctx.fillText(String(i + 1), ax + 14, ay - 10);
    });
  }
  if ($("ov-marks").checked) {
    ctx.strokeStyle = "#ff8fc7";
    ctx.fillStyle = "#ff8fc7";
    ctx.font = "12px system-ui";
    state.marks.forEach((m, i) => {
      const q = worldToGrid(m.ra, m.dec, g);
      const [cx, cy] = toCanvas(q.x, q.y);
      ctx.beginPath(); ctx.moveTo(cx - 9, cy - 9); ctx.lineTo(cx + 9, cy + 9); ctx.moveTo(cx + 9, cy - 9); ctx.lineTo(cx - 9, cy + 9); ctx.stroke();
      ctx.fillText(`M${i + 1}`, cx + 10, cy + 16);
    });
  }
  if (state.selected) {
    const [cx, cy] = toCanvas(state.selected.x, state.selected.y);
    ctx.strokeStyle = "#ffffff";
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.arc(cx, cy, 20, 0, 2 * Math.PI); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function render() {
  if (!state.stacks) return;
  const mode = $("sel-modo").value;
  $("viewer").className = `viewer modo-${mode}`;
  const eA = state.epochs[state.epA], eB = state.epochs[state.epB];
  const st = state.stacks;
  const wl = (fr) => `${fmt(Math.min(...fr.map((f) => f.wavelength)), 2)}–${fmt(Math.max(...fr.map((f) => f.wavelength)), 2)} µm`;
  if (mode === "anim") {
    const items = animationItems();
    const it = items[state.frameIdx] || items[0];
    const ref = drawImage($("cv-a"), st.a);
    drawImage($("cv-a"), it.data, { limits: $("sel-fonte").value === "epocas" ? ref : null });
    drawOverlays($("cv-a"), it.epoch);
    $("cap-a").textContent = it.label;
    $("lbl-frame").textContent = `${state.frameIdx + 1}/${items.length}`;
    $("rng-frame").value = String(state.frameIdx);
  } else {
    const lim = drawImage($("cv-a"), st.a);
    drawOverlays($("cv-a"), eA.jyear);
    drawImage($("cv-b"), st.b, { limits: $("chk-norm").checked ? { vmin: lim.vmin / st.scale, vmax: lim.vmax / st.scale } : lim });
    drawOverlays($("cv-b"), eB.jyear);
    drawImage($("cv-d"), st.diff, { symmetric: true });
    drawOverlays($("cv-d"), eB.jyear);
    $("cap-a").textContent = `A: ${eA.label} · ${formatDate(eA.mjd)} · ${st.A.length} quadros · ${wl(st.A)}`;
    $("cap-b").textContent = `B: ${eB.label} · ${formatDate(eB.mjd)} · ${st.B.length} quadros · ${wl(st.B)}`;
    $("cap-d").textContent = `B − A (vermelho = mais brilho em B; azul = em A)${st.matched ? " · λ equivalentes" : st.noMatch ? " · ATENÇÃO: nenhum par com λ equivalente (≤ 1%) — diferença pode refletir só o espectro" : ""}${$("chk-norm").checked ? ` · escala ${fmt(st.scale, 3)}` : ""}. Um par azul/vermelho indica deslocamento.`;
  }
}

function setPlaying(on) {
  state.playing = on;
  $("btn-play").textContent = on ? "❚❚" : "▶";
  $("btn-play").setAttribute("aria-label", on ? "Pausar" : "Reproduzir");
  clearInterval(state.timer);
  if (on) {
    const step = () => {
      const n = animationItems().length;
      state.frameIdx = (state.frameIdx + 1) % n;
      render();
    };
    state.timer = setInterval(step, 1200 / Number($("rng-vel").value));
  }
}

function canvasToGrid(canvas, ev) {
  const r = canvas.getBoundingClientRect();
  const n = state.meta.grid.size;
  const x = ((ev.clientX - r.left) / r.width) * n - 0.5;
  const y = n - 1 - (((ev.clientY - r.top) / r.height) * n - 0.5);
  return { x, y };
}

function onCanvasClick(ev) {
  if (!state.meta) return;
  const p = canvasToGrid(ev.currentTarget, ev);
  const w = gridToWorld(p.x, p.y, grid());
  const epoch = state.epochs[state.epA].jyear;
  const near = crossmatch(p.x, p.y, catalogOnGrid(state.meta.catalog, epoch, grid()), 1.5);
  if ($("chk-marcar").checked) {
    state.pendingMark = { ...w, x: p.x, y: p.y };
    $("form-marca").classList.remove("oculto");
    $("marca-pos").textContent = `${formatRA(w.ra)} ${formatDec(w.dec)}`;
    $("marca-nota").focus();
    return;
  }
  const n = state.meta.grid.size;
  const xi = Math.round(p.x), yi = Math.round(p.y);
  const v = state.stacks.a[yi * n + xi];
  state.selected = recenter(state.stacks.a, n, p.x, p.y, 2);
  msg($("pix-info"), `Pixel (${xi}, ${yi}) · ${formatRA(w.ra)} ${formatDec(w.dec)} · época A: ${fmt(v, 3)} MJy/sr${near ? ` · catálogo: ${near.cat} ${near.id} (${near.band} = ${fmt(near.mag, 2)}, μ = ${fmt(near.pmra, 0)}/${fmt(near.pmdec, 0)} mas/ano)` : " · sem fonte de catálogo a < 9″"}. Brilho desta fonte na etapa 4.`);
  runPhotometry(state.selected);
  render();
}

// ---------- Exportação de animação ----------
function exportGIF() {
  const n = state.meta.grid.size;
  const items = $("sel-modo").value === "anim" ? animationItems() : [{ data: state.stacks.a }, { data: state.stacks.b }];
  const lim = stretch(state.stacks.a, { mode: $("sel-stretch").value });
  const frames = items.map((it) => upscaleIndexed(stretch(it.data, { mode: $("sel-stretch").value, limits: $("sel-fonte").value === "epocas" || $("sel-modo").value !== "anim" ? lim : null }).indices, n, 6));
  const gif = encodeGIF(frames, n * 6, n * 6, palette($("sel-cmap").value), Math.round(120 / Number($("rng-vel").value)));
  download(`${state.targetId}-${state.band}.gif`, new Blob([gif], { type: "image/gif" }));
}

async function exportWebM() {
  const cv = $("cv-a");
  if (!cv.captureStream || typeof MediaRecorder === "undefined") {
    msg($("pix-info"), "Seu navegador não suporta gravação de vídeo; use Exportar GIF.", true);
    return;
  }
  const prevMode = $("sel-modo").value;
  $("sel-modo").value = "anim";
  setPlaying(false);
  const rec = new MediaRecorder(cv.captureStream(30), { mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm" });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  rec.start();
  const items = animationItems();
  for (let loop = 0; loop < 2; loop++) {
    for (let i = 0; i < items.length; i++) {
      state.frameIdx = i;
      render();
      await new Promise((r) => setTimeout(r, 1200 / Number($("rng-vel").value)));
    }
  }
  rec.stop();
  await done;
  download(`${state.targetId}-${state.band}.webm`, new Blob(chunks, { type: "video/webm" }));
  $("sel-modo").value = prevMode;
  render();
}

function exportPNG() {
  const mode = $("sel-modo").value;
  const cv = mode === "sub" ? $("cv-d") : $("cv-a");
  if (mode === "lado") {
    const out = document.createElement("canvas");
    out.width = 408 * 3 + 20;
    out.height = 408;
    const ctx = out.getContext("2d");
    ["cv-a", "cv-b", "cv-d"].forEach((id, i) => ctx.drawImage($(id), i * 418, 0));
    out.toBlob((b) => download(`${state.targetId}-${state.band}-comparacao.png`, b));
  } else cv.toBlob((b) => download(`${state.targetId}-${state.band}.png`, b));
}

// ---------- Etapa 4: detecção ----------
function detectIn(stA, stB, maskA, maskB, eA, eB, params) {
  const n = state.meta.grid.size;
  const dA = detectSources(stA, n, { nsigma: params.nsigma, mask: maskA });
  const dB = detectSources(stB, n, { nsigma: params.nsigma, mask: maskB });
  const m = matchSources(dA, dB, 2.5);
  const reg = registration(m.pairs);
  const dt = eB.jyear - eA.jyear;
  const fwhm = (state.stacks.A[0]?.psf_fwhm || 9) / state.meta.grid.scale_arcsec;
  const cands = motionCandidates(m.pairs, reg, { dtYears: dt, scale: state.meta.grid.scale_arcsec, fwhmPx: fwhm, minShift: params.minShift, minSig: params.minSig });
  return { dA, dB, m, reg, dt, cands };
}

function detectParams() {
  return { nsigma: Number($("in-nsigma").value) || 6, minShift: Number($("in-minshift").value) || 0.3, minSig: Number($("in-minsig").value) || 4, matchWave: $("chk-wave").checked };
}

function runDetection() {
  if (state.epA === state.epB) {
    $("det-resumo").innerHTML = `<p class="msg erro">Escolha duas épocas diferentes (A e B) na etapa 3.</p>`;
    return;
  }
  if (state.stacks.noMatch) {
    $("det-resumo").innerHTML = `<p class="msg erro">Nenhum quadro das épocas A e B tem λ equivalente (≤ 1%) nesta banda. Escolha outras épocas/banda ou desative “Comparar só λ equivalentes” sabendo que diferenças espectrais imitam variação.</p>`;
    return;
  }
  const params = detectParams();
  const eA = state.epochs[state.epA], eB = state.epochs[state.epB];
  const st = state.stacks;
  const r = detectIn(st.a, st.b, st.maskA, st.maskB, eA, eB, params);
  const g = grid();
  const catA = catalogOnGrid(state.meta.catalog, eA.jyear, g);
  for (const c of r.cands) {
    Object.assign(c, gridToWorld(c.a.x, c.a.y, g));
    c.match = crossmatch(c.a.x, c.a.y, catA, 1.5);
    c.comparison = compareWithCatalog(c, c.match, r.dt, g.scale);
  }
  state.cands = flagGhosts(r.cands);
  state.detRun = { ...r, params, eA, eB };
  measureTarget(r);
  renderCandidates();
  $("det-resumo").innerHTML = `<p><b>${r.dA.length}</b> fontes na época A e <b>${r.dB.length}</b> na B; <b>${r.m.pairs.length}</b> associadas, ${r.m.onlyA.length} só em A e ${r.m.onlyB.length} só em B (podem ser ruído, artefatos, variáveis ou objetos que se moveram mais de 2,5 px).</p>
  <p>Intervalo: ${fmt(r.dt, 3)} ano. Registro residual: Δx = ${fmt(r.reg.dx, 2)} px, Δy = ${fmt(r.reg.dy, 2)} px, dispersão ${fmt(r.reg.scatter, 2)} px (${r.reg.n} estrelas de referência). <b>${r.cands.length}</b> candidato(s) a movimento acima de ${params.minShift} px e ${params.minSig}σ.</p>`;
  render();
}

function measureTarget(r) {
  const n = state.meta.grid.size;
  const ref = state.meta.reference;
  const g = grid();
  const pos = (ep) => worldToGrid(...Object.values(propagate(ref.ra, ref.dec, ref.pmra, ref.pmdec, ref.epoch, ep)), g);
  const pA = pos(r.eA ? r.eA.jyear : state.epochs[state.epA].jyear);
  const pB = pos(state.epochs[state.epB].jyear);
  const st = state.stacks;
  // Usa a fonte associada mais próxima da posição prevista (centroide robusto a saturação).
  // Rejeita a fonte se outra estrela do catálogo estiver mais perto dela do que a posição prevista do alvo.
  const others = catalogOnGrid(state.meta.catalog, r.eA ? r.eA.jyear : state.epochs[state.epA].jyear, g).filter((s) => Math.hypot(s.x - pA.x, s.y - pA.y) > 0.5);
  const isTarget = (p) => { const d = Math.hypot(p.a.x - pA.x, p.a.y - pA.y); return others.every((s) => Math.hypot(s.x - p.a.x, s.y - p.a.y) > d); };
  const pair = r.m.pairs.filter((p) => Math.hypot(p.a.x - pA.x, p.a.y - pA.y) < 2.5 && isTarget(p))
    .sort((p, q) => Math.hypot(p.a.x - pA.x, p.a.y - pA.y) - Math.hypot(q.a.x - pA.x, q.a.y - pA.y))[0];
  const mA = pair ? pair.a : recenter(st.a, n, pA.x, pA.y, 1.5);
  const mB = pair ? pair.b : recenter(st.b, n, pB.x, pB.y, 1.5);
  const dx = mB.x - mA.x - r.reg.dx, dy = mB.y - mA.y - r.reg.dy;
  const pdx = pB.x - pA.x, pdy = pB.y - pA.y;
  const pmMeas = { pmra: (-dx * g.scale * 1000) / r.dt, pmdec: (dy * g.scale * 1000) / r.dt };
  const fA = aperture(st.a, n, mA.x, mA.y), fB = aperture(st.b, n, mB.x, mB.y);
  const snr = pair ? Math.min(pair.a.snr, pair.b.snr) : Math.min(fA.flux / (fA.err || 1), fB.flux / (fB.err || 1));
  // Só aceita a medida quando o alvo foi detectado e associado nas duas épocas; recentrar em ruído gera deslocamentos espúrios.
  const detected = Boolean(pair);
  const errPx = Math.hypot(r.reg.scatter, 1.5 / Math.max(snr, 1), 0.1, mA.saturated || mB.saturated ? 0.3 : 0);
  const ok = Math.hypot(dx - pdx, dy - pdy) <= 3 * errPx;
  const text = detected
    ? `Deslocamento medido do alvo: ${fmt(Math.hypot(dx, dy), 2)} px (Δx = ${fmt(dx, 2)}, Δy = ${fmt(dy, 2)}); previsto pelo catálogo: ${fmt(Math.hypot(pdx, pdy), 2)} px. Movimento próprio medido ≈ ${fmt(pmMeas.pmra, 0)} / ${fmt(pmMeas.pmdec, 0)} mas/ano (catálogo: ${fmt(ref.pmra, 0)} / ${fmt(ref.pmdec, 0)}). Incerteza ≈ ${fmt(errPx, 2)} px. ${ok ? "Medida consistente com o catálogo (≤ 3σ)." : "Medida diferente do catálogo — verifique saturação, vizinhos ou paralaxe."}${fA.saturated || fB.saturated ? " Atenção: núcleo saturado." : ""}`
    : `O alvo não foi detectado com segurança nas duas épocas desta banda. Tente outra banda (veja “Bandas sugeridas”).`;
  state.targetMeasure = { text, detected, ok };
  const box = $("alvo-medida");
  box.classList.remove("oculto");
  box.classList.toggle("destaque", detected && ok);
  box.innerHTML = `<h3>Alvo: ${escapeHtml(state.meta.name)}</h3><p>${text}</p>`;
}

function renderCandidates() {
  const tb = $("tab-cand").tBodies[0];
  if (!state.cands.length) {
    tb.innerHTML = `<tr><td colspan="7">Nenhum candidato acima dos limiares — o que é o esperado para a maioria dos campos. Reduza a significância mínima para explorar.</td></tr>`;
    return;
  }
  tb.innerHTML = state.cands.map((c, i) => `<tr data-i="${i}"><td>${i + 1}</td><td>${formatRA(c.ra, 1)}<br>${formatDec(c.dec, 0)}</td><td>${fmt(c.shift, 2)} px · ${fmt(c.sig, 1)}σ</td><td>${fmt(c.pmra, 0)} / ${fmt(c.pmdec, 0)}</td>
  <td>${c.match ? `${escapeHtml(c.match.cat)} ${escapeHtml(c.match.id)}<br><small>μ cat.: ${fmt(c.match.pmra, 0)} / ${fmt(c.match.pmdec, 0)} — ${escapeHtml(c.comparison.status)}</small>` : "<b>sem correspondência</b><br><small>requer verificação</small>"}</td>
  <td><span class="nivel ${c.level}">${c.level}</span> ${c.score}</td><td><small>${escapeHtml(c.reasons.join("; ") || "—")}</small></td></tr>`).join("");
  tb.querySelectorAll("tr").forEach((tr) => tr.addEventListener("click", () => {
    const c = state.cands[Number(tr.dataset.i)];
    state.selected = { x: c.a.x, y: c.a.y };
    tb.querySelectorAll("tr").forEach((t) => t.classList.toggle("sel", t === tr));
    runPhotometry(state.selected, c);
    render();
  }));
}

async function checkBands() {
  if (!state.detRun) runDetection();
  if (!state.detRun || !state.cands.length) return;
  const btn = $("btn-bandas");
  btn.disabled = true;
  btn.textContent = "Verificando…";
  const n = state.meta.grid.size;
  const params = state.detRun.params;
  const results = state.cands.map(() => ({ tested: 0, consistent: 0 }));
  for (const band of Object.keys(state.meta.bands)) {
    if (band === state.band) continue;
    const frames = await loadCube(state.targetId, band, state.meta);
    const eps = groupEpochs(frames);
    const near = (e) => eps.reduce((b, x) => (Math.abs(x.mjd - e.mjd) < Math.abs(b.mjd - e.mjd) ? x : b), eps[0]);
    const eA = near(state.detRun.eA), eB = near(state.detRun.eB);
    if (!eA || !eB || eA === eB) continue;
    const r = detectIn(medianStack(eA.frames, n), medianStack(eB.frames, n), combineMasks(eA.frames, n), combineMasks(eB.frames, n), eA, eB, { ...params, minShift: 0, minSig: 0 });
    state.cands.forEach((c, i) => {
      const p = r.m.pairs.find((q) => Math.hypot(q.a.x - c.a.x, q.a.y - c.a.y) < 1.5);
      if (!p) return;
      results[i].tested++;
      const sx = p.dx - r.reg.dx, sy = p.dy - r.reg.dy;
      const scaleT = (eB.jyear - eA.jyear) / state.detRun.dt;
      if (Math.hypot(sx - c.sx * scaleT, sy - c.sy * scaleT) <= 3 * Math.max(c.err, r.reg.scatter)) results[i].consistent++;
    });
  }
  state.cands.forEach((c, i) => Object.assign(c, { bands: results[i] }, reliability({ ...c, bands: results[i] })));
  state.cands.sort((a, b) => b.score - a.score);
  renderCandidates();
  render();
  btn.disabled = false;
  btn.textContent = "Verificar em todas as bandas";
}

function runPhotometry(sel = null, cand = null) {
  const n = state.meta.grid.size;
  const g = grid();
  const ref = state.meta.reference;
  let label, posAt;
  if (sel) {
    const epA = state.epochs[state.epA].jyear;
    const pm = cand ? { pmra: cand.pmra, pmdec: cand.pmdec } : { pmra: 0, pmdec: 0 };
    const w0 = gridToWorld(sel.x, sel.y, g);
    label = cand ? `candidato em ${formatRA(w0.ra, 1)} ${formatDec(w0.dec, 0)}` : `fonte selecionada em ${formatRA(w0.ra, 1)} ${formatDec(w0.dec, 0)}`;
    posAt = (ep) => worldToGrid(...Object.values(propagate(w0.ra, w0.dec, pm.pmra, pm.pmdec, epA, ep)), g);
  } else {
    label = state.meta.name;
    posAt = (ep) => worldToGrid(...Object.values(propagate(ref.ra, ref.dec, ref.pmra, ref.pmdec, ref.epoch, ep)), g);
  }
  $("fot-alvo").textContent = `— ${label} (${state.band})`;
  const epochOf = (f) => state.epochs.findIndex((e) => e.frames.includes(f));
  const pts = state.frames.map((f) => {
    const p = posAt(f.jyear);
    const c = recenter(f.data, n, p.x, p.y, 1);
    return { ...aperture(f.data, n, c.x, c.y), wavelength: f.wavelength, jyear: f.jyear, epoch: epochOf(f), f };
  });
  const series = state.epochs.map((e, i) => ({
    name: e.label, color: EPOCH_COLORS[i % EPOCH_COLORS.length],
    points: pts.filter((p) => p.epoch === i && Number.isFinite(p.flux) && p.flux > 0).map((p) => ({ x: p.wavelength, y: p.flux / 1000, err: p.err / 1000, hollow: p.saturated, title: `${formatDate(p.f.mjd)} · ${fmt(p.wavelength, 3)} µm · ${fmt(p.flux / 1000, 2)} mJy${p.saturated ? " · saturado" : ""}` })),
  }));
  scatterPlot($("plot-sed"), series, { xLabel: "λ (µm)", yLabel: "Fluxo (mJy)" });
  scatterPlot($("plot-lc"), state.epochs.map((e, i) => ({
    name: e.label, color: EPOCH_COLORS[i % EPOCH_COLORS.length],
    points: pts.filter((p) => p.epoch === i && p.flux > 0).map((p) => ({ x: p.jyear, y: abMag(p.flux), hollow: p.saturated, title: `${formatDate(p.f.mjd)} · ${fmt(p.wavelength, 3)} µm` })),
  })), { xLabel: "Data (ano)", yLabel: "Magnitude AB", invertY: true, xFormat: (v) => v.toFixed(2) });
  const v = variability(pts, { tol: 0.01 });
  state.varResult = { ...v, label };
  $("var-resumo").innerHTML = `<b>Brilho (${escapeHtml(label)}):</b> ${escapeHtml(v.verdict)}. ${escapeHtml(v.text)} ${v.nSat ? `${v.nSat} quadro(s) com núcleo saturado foram excluídos (círculos vazados).` : ""} <span class="nota">Critério: |Δmag| ≥ 0,1 e ≥ 5σ entre quadros de épocas diferentes com λ a menos de 1%. Mudanças podem vir de saturação, vizinhos ou calibração — confirme antes de concluir.</span>`;
}

// ---------- Etapa 5: marcações e compartilhamento ----------
const marksKey = (id) => `sme-marcas-${id}`;
function loadMarks(id) {
  try { return JSON.parse(localStorage.getItem(marksKey(id)) || "[]"); } catch { return []; }
}
function saveMarks() {
  localStorage.setItem(marksKey(state.targetId), JSON.stringify(state.marks));
  renderMarks();
  render();
}

function renderMarks() {
  const ul = $("lista-marcas");
  ul.innerHTML = state.marks.length ? "" : "<li>Nenhuma marcação. Ative “Modo marcar” na etapa 3 e clique na imagem.</li>";
  state.marks.forEach((m, i) => {
    const li = document.createElement("li");
    li.innerHTML = `<span><b>M${i + 1}</b> ${escapeHtml(m.kind)} · ${formatRA(m.ra, 1)} ${formatDec(m.dec, 0)}${m.note ? " — " + escapeHtml(m.note) : ""}<br><small>${escapeHtml(m.band)} · ${escapeHtml(m.author || "anônimo")} · ${escapeHtml(m.date)}</small></span>`;
    const del = document.createElement("button");
    del.textContent = "remover";
    del.setAttribute("aria-label", `Remover marcação M${i + 1}`);
    del.addEventListener("click", () => { state.marks.splice(i, 1); saveMarks(); });
    li.append(del);
    ul.append(li);
  });
}

function sessionState() {
  return {
    t: state.targetId, b: state.band, a: state.epA, e: state.epB, m: $("sel-modo").value,
    marks: state.marks.map(({ ra, dec, kind, note, author, band, date }) => ({ ra, dec, kind, note, author, band, date })),
  };
}

function reportImages() {
  return [["cv-a", "Época A"], ["cv-b", "Época B"], ["cv-d", "B − A"]].map(([id, label]) => ({ src: $(id).toDataURL("image/png"), label }));
}

function makeReport() {
  if (!state.detRun) runDetection();
  if (!state.detRun) return;
  const prev = $("sel-modo").value;
  $("sel-modo").value = "lado";
  render();
  const html = buildReportHTML({
    meta: state.meta, band: state.band, epochA: { ...state.detRun.eA, used: state.stacks.A.length }, epochB: { ...state.detRun.eB, used: state.stacks.B.length }, reg: state.detRun.reg,
    cands: state.cands, target: state.targetMeasure, variability: state.varResult, marks: state.marks,
    images: reportImages(), params: state.detRun.params,
  });
  $("sel-modo").value = prev;
  render();
  download(`relatorio-${state.targetId}-${state.band}.html`, html, "text/html");
}

function applyHash() {
  const m = location.hash.match(/s=([\w-]+)/);
  if (!m) return null;
  return decodeState(m[1]);
}

// ---------- Inicialização ----------
function bind() {
  $("in-fov").addEventListener("input", () => { $("out-fov").textContent = `${$("in-fov").value}′`; state.sky?.setFov(Number($("in-fov").value) / 60); });
  $("form-coord").addEventListener("submit", (e) => { e.preventDefault(); gotoCoords(); });
  $("btn-nome").addEventListener("click", resolveName);
  $("in-nome").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); resolveName(); } });
  $("btn-explorar").addEventListener("click", exploreRegion);
  $("sel-survey").addEventListener("change", () => state.sky?.setSurvey($("sel-survey").value));
  $("sel-band").addEventListener("change", () => selectBand($("sel-band").value));
  $("sel-epA").addEventListener("change", () => { state.epA = Number($("sel-epA").value); rebuildStacks(); });
  $("sel-epB").addEventListener("change", () => { state.epB = Number($("sel-epB").value); rebuildStacks(); });
  for (const id of ["chk-wave", "chk-norm"]) $(id).addEventListener("change", () => { rebuildStacks(); });
  for (const id of ["sel-modo", "sel-stretch", "sel-cmap", "ov-alvo", "ov-cat", "ov-det", "ov-marks"]) $(id).addEventListener("change", render);
  $("sel-fonte").addEventListener("change", () => { state.frameIdx = 0; $("rng-frame").max = String(animationItems().length - 1); render(); });
  $("btn-play").addEventListener("click", () => setPlaying(!state.playing));
  $("rng-frame").addEventListener("input", () => { state.frameIdx = Number($("rng-frame").value); render(); });
  $("rng-vel").addEventListener("input", () => state.playing && setPlaying(true));
  for (const id of ["cv-a", "cv-b", "cv-d"]) $(id).addEventListener("click", onCanvasClick);
  $("btn-gif").addEventListener("click", exportGIF);
  $("btn-webm").addEventListener("click", exportWebM);
  $("btn-png").addEventListener("click", exportPNG);
  $("form-marca").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = state.pendingMark;
    if (!p) return;
    state.marks.push({ ra: p.ra, dec: p.dec, kind: $("marca-tipo").value, note: $("marca-nota").value.trim(), author: $("in-autor").value.trim(), band: state.band, date: new Date().toISOString().slice(0, 10) });
    state.pendingMark = null;
    $("marca-nota").value = "";
    $("form-marca").classList.add("oculto");
    saveMarks();
  });
  $("marca-cancel").addEventListener("click", () => { state.pendingMark = null; $("form-marca").classList.add("oculto"); });
  $("btn-detectar").addEventListener("click", runDetection);
  $("btn-bandas").addEventListener("click", checkBands);
  $("btn-relatorio").addEventListener("click", makeReport);
  $("btn-csv").addEventListener("click", () => download(`candidatos-${state.targetId}-${state.band}.csv`, candidatesCSV(state.cands), "text/csv"));
  $("btn-json").addEventListener("click", () => download(`sessao-${state.targetId}.json`, JSON.stringify({ ...sessionState(), params: detectParams(), gerado: new Date().toISOString() }, null, 1), "application/json"));
  $("btn-link").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}#s=${encodeState(sessionState())}`;
    history.replaceState(null, "", url);
    try { await navigator.clipboard.writeText(url); msg($("share-msg"), "Link copiado! Ele reabre este alvo, banda, épocas e marcações."); }
    catch { msg($("share-msg"), url); }
  });
  $("btn-import").addEventListener("click", () => $("file-import").click());
  $("file-import").addEventListener("change", async () => {
    const file = $("file-import").files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const marks = (data.marks || []).filter((m) => Number.isFinite(m.ra) && Number.isFinite(m.dec));
      if (data.t && data.t !== state.targetId) await selectTarget(data.t);
      state.marks.push(...marks.map((m) => ({ ...m, kind: String(m.kind || "Outro"), note: String(m.note || "") })));
      saveMarks();
      msg($("share-msg"), `${marks.length} marcação(ões) importada(s).`);
    } catch { msg($("share-msg"), "Arquivo inválido.", true); }
  });
  $("btn-limpar").addEventListener("click", () => { if (confirm("Remover todas as marcações deste alvo?")) { state.marks = []; saveMarks(); } });
  $("btn-tour").addEventListener("click", async () => {
    await state.ready;
    await selectTarget("barnard", { band: "D1" });
    $("sel-modo").value = "lado";
    render();
    runDetection();
    $("etapa3").scrollIntoView();
  });
}

function renderTests() {
  $("tab-testes").innerHTML = state.index.map((t) => `<tr><td><b>${escapeHtml(t.name)}</b></td><td data-goal="${t.id}"></td><td data-bands="${t.id}"></td><td data-exp="${t.id}"></td></tr>`).join("");
  for (const t of state.index) {
    loadMeta(t.id).then((m) => {
      document.querySelector(`[data-goal="${t.id}"]`).textContent = m.goal;
      document.querySelector(`[data-bands="${t.id}"]`).textContent = m.bands_hint;
      const pm = Math.hypot(m.reference.pmra, m.reference.pmdec) / 1000;
      document.querySelector(`[data-exp="${t.id}"]`).textContent = pm > 1 ? `Deslocamento de ~${fmt(pm / 2 / m.grid.scale_arcsec, 2)} px em 6 meses (${fmt(pm, 2)}″/ano).` : "Movimento próprio desprezível; foco em brilho.";
    });
  }
}

async function init() {
  $("sel-cmap").innerHTML = COLORMAPS.filter((c) => c !== "diferenca").map((c) => `<option value="${c}">${c}</option>`).join("");
  $("sel-cmap").value = "infravermelho";
  bind();
  try {
    state.index = await loadIndex();
  } catch (e) {
    msg($("coord-msg"), e.message, true);
    return;
  }
  renderTargets();
  renderTests();
  state.sky = initSky($("aladin"), state.index, {
    onClick: (ra, dec) => { $("in-ra").value = formatRA(ra); $("in-dec").value = formatDec(dec).replace("−", "-"); msg($("coord-msg"), `Selecionado no mapa: ${formatRA(ra)} ${formatDec(dec)}.`); },
    onTarget: (id) => selectTarget(id, { scroll: true }),
    onError: (text) => { $("aladin").innerHTML = `<p class="msg erro" style="padding:1rem">${escapeHtml(text)}</p>`; },
  });
  const shared = applyHash();
  if (shared?.t && state.index.some((t) => t.id === shared.t)) {
    await selectTarget(shared.t, { band: shared.b, epA: shared.a, epB: shared.e });
    if (shared.m) $("sel-modo").value = shared.m;
    if (Array.isArray(shared.marks) && shared.marks.length) {
      const known = new Set(state.marks.map((m) => `${m.ra.toFixed(6)},${m.dec.toFixed(6)}`));
      state.marks.push(...shared.marks.filter((m) => !known.has(`${m.ra.toFixed(6)},${m.dec.toFixed(6)}`)));
      saveMarks();
    }
    render();
    $("etapa3").scrollIntoView();
  } else {
    state.ready = selectTarget(state.index[0].id);
    await state.ready;
  }
}

init();
