// Mapa interativo do céu com Aladin Lite v3 (CDS) e HiPS da SPHEREx.

export function initSky(el, targets, { onClick, onTarget, onError }) {
  const api = { aladin: null, queue: [] };
  const run = (fn) => (api.aladin ? fn(api.aladin) : api.queue.push(fn));
  const start = () => {
    if (!window.A) {
      onError("Mapa indisponível (sem conexão com o CDS). As etapas 2 a 5 continuam funcionando com os dados locais.");
      return;
    }
    window.A.init.then(() => {
      const a = window.A.aladin(el, {
        survey: "CDS/P/SPHEREx/QR2/color", fov: 0.5, target: `${targets[0]?.ra ?? 0} ${targets[0]?.dec ?? 0}`,
        cooFrame: "ICRS", showReticle: true, showCooGrid: false, showFullscreenControl: true, showLayersControl: true,
      });
      const cat = window.A.catalog({ name: "Alvos preparados", sourceSize: 16, color: "#00ffc8", onClick: "showPopup" });
      a.addCatalog(cat);
      cat.addSources(targets.map((t) => window.A.marker(t.ra, t.dec, { popupTitle: t.name, popupDesc: `${t.kind}<br><a href="#etapa2" data-alvo="${t.id}">Abrir imagens</a>` })));
      el.addEventListener("click", (e) => {
        const link = e.target.closest?.("[data-alvo]");
        if (link) { e.preventDefault(); onTarget(link.dataset.alvo); }
      });
      api.field = window.A.graphicOverlay({ color: "#ff6b3d", lineWidth: 2 });
      a.addOverlay(api.field);
      a.on("click", (o) => { if (o && Number.isFinite(o.ra)) onClick(o.ra, o.dec); });
      api.aladin = a;
      api.queue.splice(0).forEach((fn) => fn(a));
    }).catch(() => onError("Não foi possível iniciar o mapa do céu."));
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start);
  return {
    goto: (ra, dec, fov) => run((a) => { a.gotoRaDec(ra, dec); if (fov) a.setFoV(fov); }),
    setFov: (fov) => run((a) => a.setFoV(fov)),
    setSurvey: (id) => run((a) => (a.setBaseImageLayer ? a.setBaseImageLayer(a.newImageSurvey ? a.newImageSurvey(id) : id) : a.setImageSurvey(id))),
    showField: (ra, dec, size) => run(() => {
      api.field.removeAll();
      const h = size / 2, c = Math.cos((dec * Math.PI) / 180);
      api.field.add(window.A.polygon([[ra - h / c, dec - h], [ra + h / c, dec - h], [ra + h / c, dec + h], [ra - h / c, dec + h]]));
    }),
  };
}
