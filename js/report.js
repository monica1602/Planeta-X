// Geração de relatórios (HTML/CSV/JSON) e links compartilháveis.
import { formatRA, formatDec, formatDate } from "./coords.js";

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");

export function candidatesCSV(cands) {
  const head = ["x_px", "y_px", "ra_deg", "dec_deg", "deslocamento_px", "significancia_sigma", "pmra_mas_ano", "pmdec_mas_ano", "confiabilidade", "nivel", "catalogo", "pm_catalogo_mas_ano", "comparacao", "observacoes"];
  const rows = cands.map((c) => [
    f(c.x, 2), f(c.y, 2), f(c.ra, 6), f(c.dec, 6), f(c.shift, 2), f(c.sig, 1), f(c.pmra, 0), f(c.pmdec, 0), c.score, c.level,
    c.match ? `${c.match.cat} ${c.match.id}` : "sem correspondência",
    c.match && c.match.pmra != null ? `${f(c.match.pmra, 0)};${f(c.match.pmdec, 0)}` : "",
    c.comparison?.status || "", (c.reasons || []).join("; "),
  ]);
  return [head, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
}

export function encodeState(state) {
  const json = JSON.stringify(state);
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeState(s) {
  try {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch {
    return null;
  }
}

export function buildReportHTML({ meta, band, epochA, epochB, reg, cands, target, variability, marks, images, params }) {
  const ref = meta.reference;
  const rows = cands.map((c, i) => `<tr><td>${i + 1}</td><td>${formatRA(c.ra)}<br>${formatDec(c.dec)}</td><td>${f(c.shift, 2)} px (${f(c.sig, 1)}σ)</td><td>${f(c.pmra, 0)} / ${f(c.pmdec, 0)}</td><td>${c.score} — ${c.level}</td><td>${c.match ? escapeHtml(`${c.match.cat} ${c.match.id}`) : "sem correspondência"}</td><td>${escapeHtml(c.comparison?.status || "")}</td><td>${escapeHtml((c.reasons || []).join("; "))}</td></tr>`).join("");
  const markRows = marks.map((m, i) => `<tr><td>${i + 1}</td><td>${formatRA(m.ra)} ${formatDec(m.dec)}</td><td>${escapeHtml(m.kind)}</td><td>${escapeHtml(m.note)}</td><td>${escapeHtml(m.author || "")}</td></tr>`).join("");
  const frameRows = [...epochA.frames, ...epochB.frames].map((fr) => `<tr><td>${escapeHtml(fr.obs_id)}</td><td>${formatDate(fr.mjd)}</td><td>${f(fr.wavelength, 3)} µm</td><td><a href="${escapeHtml(fr.url)}">FITS</a></td></tr>`).join("");
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório — ${escapeHtml(meta.name)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#111}table{border-collapse:collapse;width:100%;margin:1rem 0;font-size:.9rem}td,th{border:1px solid #ccc;padding:.35rem;text-align:left;vertical-align:top}th{background:#eef}img{image-rendering:pixelated;width:260px;border:1px solid #999}.imgs{display:flex;gap:1rem;flex-wrap:wrap}.aviso{background:#fff6dd;border-left:4px solid #e0a800;padding:.6rem 1rem}</style></head><body>
<h1>SPHEREx Motion Explorer — relatório</h1>
<p>Gerado em ${new Date().toLocaleString("pt-BR")}. Dados: SPHEREx ${escapeHtml(meta.collection)} (NASA/IPAC IRSA), banda ${escapeHtml(band)}.</p>
<h2>Alvo</h2>
<p><b>${escapeHtml(meta.name)}</b> — ${escapeHtml(meta.kind)}<br>Centro da grade (época ${meta.center.epoch}): ${formatRA(meta.center.ra)} ${formatDec(meta.center.dec)}<br>
Referência: ${escapeHtml(ref.source)} — μα* = ${f(ref.pmra, 1)} mas/ano, μδ = ${f(ref.pmdec, 1)} mas/ano ${ref.mag ? "— " + escapeHtml(ref.mag) : ""}</p>
<h2>Comparação temporal</h2>
<p>${escapeHtml(epochA.label)}: ${formatDate(epochA.mjdStart)}–${formatDate(epochA.mjdEnd)} (${epochA.used ?? epochA.frames.length} de ${epochA.frames.length} quadros na comparação) × ${escapeHtml(epochB.label)}: ${formatDate(epochB.mjdStart)}–${formatDate(epochB.mjdEnd)} (${epochB.used ?? epochB.frames.length} de ${epochB.frames.length} quadros na comparação). Intervalo: ${f(epochB.jyear - epochA.jyear, 3)} ano.<br>
Parâmetros: limiar ${params.nsigma}σ, deslocamento mínimo ${params.minShift} px, comprimentos de onda equivalentes: ${params.matchWave ? "sim" : "não"}.<br>
Registro residual: Δx = ${f(reg.dx, 2)} px, Δy = ${f(reg.dy, 2)} px, dispersão ${f(reg.scatter, 2)} px (${reg.n} estrelas).</p>
${images ? `<div class="imgs">${images.map((im) => `<figure><img src="${im.src}" alt="${escapeHtml(im.label)}"><figcaption>${escapeHtml(im.label)}</figcaption></figure>`).join("")}</div>` : ""}
${target ? `<h2>Medida do alvo</h2><p>${escapeHtml(target.text)}</p>` : ""}
${variability ? `<h2>Brilho</h2><p>${escapeHtml(variability.verdict)} — ${escapeHtml(variability.text)}</p>` : ""}
<h2>Candidatos a movimento (${cands.length})</h2>
<table><tr><th>#</th><th>Posição</th><th>Deslocamento</th><th>μα* / μδ (mas/ano)</th><th>Confiabilidade</th><th>Catálogo</th><th>Comparação</th><th>Observações</th></tr>${rows || '<tr><td colspan="8">Nenhum candidato acima dos limiares.</td></tr>'}</table>
<h2>Marcações do usuário (${marks.length})</h2>
<table><tr><th>#</th><th>Posição</th><th>Tipo</th><th>Nota</th><th>Autor</th></tr>${markRows || '<tr><td colspan="5">Nenhuma marcação.</td></tr>'}</table>
<p class="aviso">Candidatos são hipóteses que exigem validação independente (outras bandas, outras épocas, catálogos Gaia/WISE e revisão por especialistas). Esta ferramenta não afirma descobertas. "Planeta X" é apenas o nome do desafio.</p>
<h2>Observações usadas</h2>
<table><tr><th>obs_id</th><th>Data</th><th>λ no alvo</th><th>Arquivo</th></tr>${frameRows}</table>
</body></html>`;
}

export function download(name, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
