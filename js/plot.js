// Gráficos de dispersão simples em SVG (sem dependências externas).

const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

function niceTicks(min, max, n = 5) {
  const span = max - min || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || mag * 10;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toPrecision(10));
  return ticks;
}

/**
 * series: [{ name, color, points: [{x, y, err?, hollow?, title?}] }]
 * opts: { xLabel, yLabel, invertY, xFormat }
 */
export function scatterPlot(container, series, opts = {}) {
  container.innerHTML = "";
  const W = 560, H = 300, m = { l: 62, r: 14, t: 14, b: 44 };
  const pts = series.flatMap((s) => s.points).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!pts.length) {
    container.textContent = "Sem dados suficientes para o gráfico.";
    return;
  }
  let [x0, x1] = [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))];
  let [y0, y1] = [Math.min(...pts.map((p) => p.y - (p.err || 0))), Math.max(...pts.map((p) => p.y + (p.err || 0)))];
  const px = (x1 - x0) * 0.05 || 1, py = (y1 - y0) * 0.08 || 1;
  x0 -= px; x1 += px; y0 -= py; y1 += py;
  const sx = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (y) => (opts.invertY ? m.t + ((y - y0) / (y1 - y0)) * (H - m.t - m.b) : H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b));
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "plot", role: "img", "aria-label": opts.title || "gráfico" });
  const fmt = opts.xFormat || ((v) => String(v));
  for (const t of niceTicks(x0, x1, 6)) {
    svg.append(el("line", { x1: sx(t), x2: sx(t), y1: m.t, y2: H - m.b, class: "grid" }));
    svg.append(el("text", { x: sx(t), y: H - m.b + 16, "text-anchor": "middle", class: "tick" }, fmt(t)));
  }
  for (const t of niceTicks(y0, y1, 5)) {
    svg.append(el("line", { x1: m.l, x2: W - m.r, y1: sy(t), y2: sy(t), class: "grid" }));
    svg.append(el("text", { x: m.l - 6, y: sy(t) + 4, "text-anchor": "end", class: "tick" }, String(t)));
  }
  svg.append(el("text", { x: (W + m.l) / 2, y: H - 6, "text-anchor": "middle", class: "label" }, opts.xLabel || ""));
  svg.append(el("text", { x: 14, y: (H - m.b) / 2, transform: `rotate(-90 14 ${(H - m.b) / 2})`, "text-anchor": "middle", class: "label" }, opts.yLabel || ""));
  for (const s of series) {
    for (const p of s.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const g = el("g");
      if (p.err) g.append(el("line", { x1: sx(p.x), x2: sx(p.x), y1: sy(p.y - p.err), y2: sy(p.y + p.err), stroke: s.color, "stroke-width": 1 }));
      const c = el("circle", { cx: sx(p.x), cy: sy(p.y), r: 4, fill: p.hollow ? "none" : s.color, stroke: s.color, "stroke-width": 1.5 });
      if (p.title) c.append(el("title", {}, p.title));
      g.append(c);
      svg.append(g);
    }
  }
  const legend = document.createElement("div");
  legend.className = "legend";
  for (const s of series) {
    const item = document.createElement("span");
    item.innerHTML = `<i style="background:${s.color}"></i>${s.name}`;
    legend.append(item);
  }
  container.append(svg, legend);
}
