"""Prepara recortes reais da SPHEREx (DR1, IRSA) para o SPHEREx Motion Explorer.

Para cada alvo:
  1. obtém posição e movimento próprio de referência (Gaia DR3 ou CatWISE2020, via IRSA TAP);
  2. consulta o serviço SIA da IRSA (coleção spherex_dr1) e lista as imagens nível 2;
  3. lê só o recorte necessário de cada imagem no bucket público da AWS (nasa-irsa-spherex);
  4. reprojeta cada recorte numa grade comum (TAN, norte para cima, 6,15"/px) — é o alinhamento;
  5. grava cubos Float32 por detector (D1..D6), máscaras de qualidade e metadados JSON;
  6. salva as fontes de catálogo (Gaia DR3 + CatWISE2020) do campo para validação.

Uso:
  python pipeline/build_targets.py                    # todos os alvos de TARGETS
  python pipeline/build_targets.py barnard r-dra      # alguns alvos
  python pipeline/build_targets.py --custom meu-alvo 269.45 4.74 "Meu alvo"
"""

import argparse
import csv
import io
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import requests
from astropy import units as u
from astropy.coordinates import Distance, SkyCoord
from astropy.io import fits
from astropy.time import Time
from astropy.wcs import WCS, FITSFixedWarning
from scipy.ndimage import map_coordinates
import warnings

from astropy import log as astropy_log

astropy_log.setLevel("WARNING")
warnings.simplefilter("ignore", FITSFixedWarning)
warnings.filterwarnings("ignore", message=".*SIP.*")

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
IRSA_SIA = "https://irsa.ipac.caltech.edu/SIA"
IRSA_TAP = "https://irsa.ipac.caltech.edu/TAP/sync"
COLLECTION = "spherex_dr1"
IBE_PREFIX = "https://irsa.ipac.caltech.edu/ibe/data/spherex/"
S3_PREFIX = "s3://nasa-irsa-spherex/"

GRID = 51  # pixels por lado (~5,2 arcmin)
SCALE_ARCSEC = 6.15  # escala nativa da SPHEREx
MAX_FRAMES_PER_BAND = 48
GRID_EPOCH = 2026.0  # época usada para centralizar a grade

# Bits da extensão FLAGS (cabeçalho MSKNxxxx dos arquivos nível 2).
BAD_BITS = [0, 1, 2, 6, 9, 10, 11, 15, 19]  # TRANSIENT, OVERFLOW, SUR_ERROR, NONFUNC, MISSING_DATA, HOT, COLD, NONLINEAR, OUTLIER
ARTIFACT_BITS = [17, 20, 22, 23, 24, 25, 26, 27, 28]  # PERSIST, CROSSTALK, GHOST*, STREAK, BLOOM, SNOWBALL, HALO
BAD_MASK = sum(1 << b for b in BAD_BITS)
ARTIFACT_MASK = sum(1 << b for b in ARTIFACT_BITS)

# Posições aproximadas (J2000) usadas apenas para localizar a fonte no catálogo de referência.
TARGETS = {
    "barnard": dict(
        name="Estrela de Barnard", ra=269.45207, dec=4.69339, epoch=2000.0,
        pmra=-802.8, pmdec=10362.5, catalog="gaia",
        kind="Anã vermelha (M4V) — maior movimento próprio conhecido",
        goal="Visualizar movimento próprio: ~10,4\"/ano, cerca de 1 pixel SPHEREx a cada 7 meses.",
        bands_hint="D1–D3 (1–2,4 µm), onde a estrela é muito brilhante.",
    ),
    "eps-indi-b": dict(
        name="Epsilon Indi B", ra=331.0438, dec=-56.7827, epoch=2000.0,
        pmra=3982.0, pmdec=-2470.0, catalog="gaia",
        kind="Par de anãs marrons (T1 + T6) a 3,6 pc",
        goal="Testar anãs marrons e separação de fontes: Ba e Bb estão a ~0,7\" (não resolvidas) e Eps Indi A (V≈4,7) fica a ~6,7'.",
        bands_hint="D4–D6 (2,4–5 µm): anãs T são mais brilhantes perto de 4,5 µm.",
    ),
    "wise-0855": dict(
        name="WISE 0855−0714", ra=133.795129, dec=-7.245147, epoch=2014.0,
        pmra=-8118.0, pmdec=677.0, catalog="catwise",
        kind="Anã marrom Y (≈250 K) — objeto mais frio conhecido fora do Sistema Solar",
        goal="Localizar e acompanhar uma fonte de movimento próprio elevado (~8,1\"/ano).",
        bands_hint="D6 (4,4–5 µm). Em D1–D3 a fonte é praticamente invisível.",
    ),
    "rw-aur": dict(
        name="RW Aurigae", ra=76.95646, dec=30.40141, epoch=2000.0,
        pmra=3.0, pmdec=-25.0, catalog="gaia",
        kind="Sistema binário de estrelas T Tauri jovens",
        goal="Investigar variações de brilho; A e B (~1,4\") não são resolvidas pela SPHEREx.",
        bands_hint="Todas; compare apenas comprimentos de onda equivalentes entre épocas.",
    ),
    "r-dra": dict(
        name="R Draconis", ra=248.16742, dec=66.75508, epoch=2000.0,
        pmra=-12.0, pmdec=25.0, catalog="gaia",
        kind="Estrela variável Mira (período ~246 dias)",
        goal="Visualizar variabilidade temporal; o campo fica perto do polo norte da eclíptica, com muitas visitas.",
        bands_hint="D1–D3; atenção à saturação de estrelas muito brilhantes.",
    ),
}


def tap(query):
    r = requests.post(IRSA_TAP, data={"QUERY": query, "FORMAT": "csv"}, timeout=180)
    r.raise_for_status()
    if r.text.lstrip().startswith("<"):
        raise RuntimeError(r.text[:500])
    return list(csv.DictReader(io.StringIO(r.text)))


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def propagate(ra, dec, pmra_mas, pmdec_mas, epoch_from, epoch_to, plx_mas=None):
    kw = {}
    if plx_mas and plx_mas > 0:
        kw["distance"] = Distance(parallax=plx_mas * u.mas)
    c = SkyCoord(ra * u.deg, dec * u.deg, pm_ra_cosdec=pmra_mas * u.mas / u.yr,
                 pm_dec=pmdec_mas * u.mas / u.yr, obstime=Time(epoch_from, format="jyear"), **kw)
    c2 = c.apply_space_motion(new_obstime=Time(epoch_to, format="jyear"))
    return float(c2.ra.deg), float(c2.dec.deg)


def reference_solution(t):
    """Busca a fonte no catálogo de referência perto da posição prevista."""
    if t["catalog"] == "gaia":
        ra, dec = propagate(t["ra"], t["dec"], t["pmra"], t["pmdec"], t["epoch"], 2016.0)
        rows = tap(
            "select source_id,ra,dec,pmra,pmdec,parallax,phot_g_mean_mag from gaia_dr3_source "
            f"where contains(point('ICRS',ra,dec),circle('ICRS',{ra},{dec},{20/3600}))=1"
        )
        rows = [r for r in rows if fnum(r["pmra"]) is not None]
        if rows:
            def score(r):
                dpm = np.hypot(fnum(r["pmra"]) - t["pmra"], fnum(r["pmdec"]) - t["pmdec"])
                return dpm + 50 * (fnum(r["phot_g_mean_mag"]) or 30)
            r = min(rows, key=score)
            return dict(ra=fnum(r["ra"]), dec=fnum(r["dec"]), epoch=2016.0, pmra=fnum(r["pmra"]),
                        pmdec=fnum(r["pmdec"]), parallax=fnum(r["parallax"]),
                        source=f"Gaia DR3 {r['source_id']}", mag=f"G = {fnum(r['phot_g_mean_mag']):.2f}")
    elif t["catalog"] == "catwise":
        ra, dec = propagate(t["ra"], t["dec"], t["pmra"], t["pmdec"], t["epoch"], 2015.4)
        rows = tap(
            "select source_name,ra_pm,dec_pm,pmra,pmdec,par_pm,w1mpro_pm,w2mpro_pm,meanobsmjd from catwise_2020 "
            f"where contains(point('ICRS',ra,dec),circle('ICRS',{ra},{dec},{30/3600}))=1"
        )
        if rows:
            r = max(rows, key=lambda r: np.hypot(fnum(r["pmra"]) or 0, fnum(r["pmdec"]) or 0))
            ep = Time(fnum(r["meanobsmjd"]), format="mjd").jyear
            return dict(ra=fnum(r["ra_pm"]), dec=fnum(r["dec_pm"]), epoch=round(ep, 3),
                        pmra=fnum(r["pmra"]) * 1000, pmdec=fnum(r["pmdec"]) * 1000,
                        parallax=(fnum(r["par_pm"]) or 0) * 1000,
                        source=f"CatWISE2020 {r['source_name']}",
                        mag=f"W1 = {fnum(r['w1mpro_pm']):.2f}, W2 = {fnum(r['w2mpro_pm']):.2f}")
    if t["catalog"] != "none":
        print("  ! fonte não encontrada no catálogo; usando valores aproximados", file=sys.stderr)
    return dict(ra=t["ra"], dec=t["dec"], epoch=t["epoch"], pmra=t["pmra"], pmdec=t["pmdec"], parallax=None,
                source="valores aproximados (literatura)" if t["catalog"] != "none" else "coordenadas informadas", mag="")


def sia_frames(ra, dec):
    r = requests.get(IRSA_SIA, params={"COLLECTION": COLLECTION, "POS": f"circle {ra} {dec} 0.002",
                                       "RESPONSEFORMAT": "CSV"}, timeout=180)
    r.raise_for_status()
    rows = list(csv.reader(io.StringIO(r.text)))
    head = rows[0]
    out = []
    for row in rows[1:]:
        d = dict(zip(head, row))  # cloud_access tem vírgulas; usamos só as colunas iniciais
        if d.get("dataproduct_subtype") != "science" or not d.get("access_url", "").startswith(IBE_PREFIX):
            continue
        out.append(dict(obs_id=d["obs_id"], band=d["energy_bandpassname"].replace("SPHEREx-", ""),
                        url=d["access_url"], t_min=float(d["t_min"]), t_max=float(d["t_max"]),
                        em_min=float(d["em_min"]) * 1e6, em_max=float(d["em_max"]) * 1e6))
    return out


def output_wcs(ra, dec):
    w = WCS(naxis=2)
    w.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    w.wcs.crval = [ra, dec]
    w.wcs.crpix = [(GRID + 1) / 2, (GRID + 1) / 2]
    w.wcs.cdelt = [-SCALE_ARCSEC / 3600, SCALE_ARCSEC / 3600]
    return w


def cut_frame(frame, out_world):
    s3 = S3_PREFIX + frame["url"][len(IBE_PREFIX):]
    with fits.open(s3, use_fsspec=True, fsspec_kwargs={"anon": True}) as h:
        hdr = h["IMAGE"].header
        w = WCS(hdr)
        px, py = w.all_world2pix(out_world[0], out_world[1], 0)
        ny, nx = hdr["NAXIS2"], hdr["NAXIS1"]
        x0, x1 = int(np.floor(np.nanmin(px))) - 2, int(np.ceil(np.nanmax(px))) + 3
        y0, y1 = int(np.floor(np.nanmin(py))) - 2, int(np.ceil(np.nanmax(py))) + 3
        if x1 < 0 or y1 < 0 or x0 >= nx or y0 >= ny:
            return None
        cx0, cx1, cy0, cy1 = max(x0, 0), min(x1, nx), max(y0, 0), min(y1, ny)
        img = np.full((y1 - y0, x1 - x0), np.nan, np.float32)
        flg = np.full((y1 - y0, x1 - x0), 1 << 9, np.int64)
        img[cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0] = h["IMAGE"].section[cy0:cy1, cx0:cx1]
        flg[cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0] = h["FLAGS"].section[cy0:cy1, cx0:cx1]
        tx, ty = w.all_world2pix([[frame["ra_t"], frame["dec_t"]]], 0)[0]
        try:
            ww = WCS(hdr, fobj=h, key="W")
            wav, bw = ww.pixel_to_world_values(tx, ty)
            wav, bw = float(wav), float(bw)
        except Exception:
            wav, bw = (frame["em_min"] + frame["em_max"]) / 2, None
        meta = dict(mjd=hdr.get("MJD-AVG"), date=hdr.get("DATE-AVG"), exptime=hdr.get("XPOSURE"),
                    psf_fwhm=hdr.get("PSF_FWHM"), detector=hdr.get("DETECTOR"))
    coords = np.vstack([py.ravel() - y0, px.ravel() - x0])
    data = map_coordinates(img, coords, order=1, mode="constant", cval=np.nan).reshape(GRID, GRID)
    f = map_coordinates(flg.astype(np.float64), coords, order=0, mode="constant", cval=1 << 9).astype(np.int64)
    f = f.reshape(GRID, GRID)
    mask = np.zeros((GRID, GRID), np.uint8)
    mask[(f & BAD_MASK) != 0] = 1
    mask[(f & ARTIFACT_MASK) != 0] |= 2
    data[mask & 1 == 1] = np.nan
    frac_bad = float(np.mean(~np.isfinite(data)))
    if frac_bad > 0.35 or not (0 <= tx < nx and 0 <= ty < ny):
        return None
    return data.astype(np.float32), mask, dict(meta, wavelength=wav, bandwidth=bw, frac_bad=round(frac_bad, 3))


def field_catalog(ra, dec):
    rad = GRID * SCALE_ARCSEC / 3600 * 0.75
    out = []
    try:
        rows = tap(
            "select source_id,ra,dec,pmra,pmdec,parallax,phot_g_mean_mag from gaia_dr3_source "
            f"where contains(point('ICRS',ra,dec),circle('ICRS',{ra},{dec},{rad}))=1 and phot_g_mean_mag < 18"
        )
        for r in rows:
            out.append(dict(cat="Gaia DR3", id=r["source_id"], ra=fnum(r["ra"]), dec=fnum(r["dec"]), epoch=2016.0,
                            pmra=fnum(r["pmra"]), pmdec=fnum(r["pmdec"]), mag=fnum(r["phot_g_mean_mag"]), band="G"))
    except Exception as e:  # serviço externo indisponível
        print("  ! Gaia:", e, file=sys.stderr)
    try:
        rows = tap(
            "select source_name,ra_pm,dec_pm,pmra,pmdec,w2mpro_pm,meanobsmjd from catwise_2020 "
            f"where contains(point('ICRS',ra,dec),circle('ICRS',{ra},{dec},{rad}))=1 and w2mpro_pm < 15"
        )
        for r in rows:
            out.append(dict(cat="CatWISE2020", id=r["source_name"], ra=fnum(r["ra_pm"]), dec=fnum(r["dec_pm"]),
                            epoch=round(Time(fnum(r["meanobsmjd"]), format="mjd").jyear, 3),
                            pmra=(fnum(r["pmra"]) or 0) * 1000, pmdec=(fnum(r["pmdec"]) or 0) * 1000,
                            mag=fnum(r["w2mpro_pm"]), band="W2"))
    except Exception as e:
        print("  ! CatWISE:", e, file=sys.stderr)
    for s in out:
        for k in ("ra", "dec"):
            s[k] = round(s[k], 7)
        for k in ("pmra", "pmdec", "mag"):
            s[k] = None if s[k] is None or not np.isfinite(s[k]) else round(s[k], 3)
    return out


def select_frames(frames):
    frames = sorted(frames, key=lambda f: f["t_min"])
    if len(frames) <= MAX_FRAMES_PER_BAND:
        return frames
    idx = np.unique(np.linspace(0, len(frames) - 1, MAX_FRAMES_PER_BAND).round().astype(int))
    return [frames[i] for i in idx]


def build(tid, t):
    print(f"== {tid}: {t['name']}")
    ref = reference_solution(t)
    print("  referência:", ref["source"])
    ra_c, dec_c = propagate(ref["ra"], ref["dec"], ref["pmra"], ref["pmdec"], ref["epoch"], GRID_EPOCH, ref["parallax"])
    frames = sia_frames(ra_c, dec_c)
    print(f"  {len(frames)} imagens SPHEREx DR1 no SIA")
    wout = output_wcs(ra_c, dec_c)
    yy, xx = np.mgrid[0:GRID, 0:GRID]
    world = wout.all_pix2world(xx.ravel(), yy.ravel(), 0)
    outdir = DATA / tid
    outdir.mkdir(parents=True, exist_ok=True)
    bands = {}
    for band in sorted({f["band"] for f in frames}):
        sel = select_frames([f for f in frames if f["band"] == band])
        for f in sel:
            ep = Time(f["t_min"], format="mjd").jyear
            f["ra_t"], f["dec_t"] = propagate(ref["ra"], ref["dec"], ref["pmra"], ref["pmdec"], ref["epoch"], ep, ref["parallax"])
        with ThreadPoolExecutor(12) as ex:
            res = list(ex.map(lambda f: _safe(cut_frame, f, world), sel))
        cube, masks, meta = [], [], []
        for f, r in zip(sel, res):
            if r is None:
                continue
            d, m, md = r
            cube.append(d)
            masks.append(m)
            meta.append(dict(obs_id=f["obs_id"], mjd=round(md["mjd"] or f["t_min"], 6), date=md["date"],
                             wavelength=round(md["wavelength"], 4),
                             bandwidth=None if md["bandwidth"] is None else round(md["bandwidth"], 4),
                             exptime=md["exptime"], psf_fwhm=None if md["psf_fwhm"] is None else round(md["psf_fwhm"], 2),
                             frac_bad=md["frac_bad"], url=f["url"]))
        if not cube:
            continue
        np.stack(cube).astype("<f4").tofile(outdir / f"{band}.f32")
        np.stack(masks).astype(np.uint8).tofile(outdir / f"{band}.mask")
        bands[band] = dict(em_min=round(min(f["em_min"] for f in sel), 3), em_max=round(max(f["em_max"] for f in sel), 3),
                           n_available=sum(1 for f in frames if f["band"] == band), frames=meta)
        print(f"  {band}: {len(cube)} recortes")
    meta = dict(id=tid, name=t["name"], kind=t.get("kind", ""), goal=t.get("goal", ""), bands_hint=t.get("bands_hint", ""),
                reference=ref, center=dict(ra=round(ra_c, 7), dec=round(dec_c, 7), epoch=GRID_EPOCH),
                grid=dict(size=GRID, scale_arcsec=SCALE_ARCSEC, projection="TAN", north_up=True),
                collection=COLLECTION, n_frames_total=len(frames), bands=bands,
                catalog=field_catalog(ra_c, dec_c),
                generated=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    (outdir / "meta.json").write_text(json.dumps(clean(meta), ensure_ascii=False, indent=1, allow_nan=False))
    return dict(id=tid, name=t["name"], kind=t.get("kind", ""), ra=meta["center"]["ra"], dec=meta["center"]["dec"],
                bands=list(bands), n_frames=sum(len(b["frames"]) for b in bands.values()))


def _safe(fn, f, world):
    for attempt in range(3):
        try:
            return fn(f, world)
        except Exception as e:
            err = e
    print(f"  ! falha em {f['obs_id']}: {err}", file=sys.stderr)
    return None


def clean(o):
    """Converte NaN/inf em null para gerar JSON válido no navegador."""
    if isinstance(o, float) and not math.isfinite(o):
        return None
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, list):
        return [clean(v) for v in o]
    return o


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("targets", nargs="*")
    ap.add_argument("--custom", nargs=4, metavar=("ID", "RA", "DEC", "NOME"))
    a = ap.parse_args()
    index_path = DATA / "targets.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else []
    todo = {}
    if a.custom:
        cid, ra, dec, name = a.custom
        todo[cid] = dict(name=name, ra=float(ra), dec=float(dec), epoch=GRID_EPOCH, pmra=0.0, pmdec=0.0,
                         catalog="none", kind="Região personalizada", goal="Exploração livre.", bands_hint="")
    else:
        todo = {k: TARGETS[k] for k in (a.targets or TARGETS)}
    for tid, t in todo.items():
        entry = build(tid, t)
        index = [e for e in index if e["id"] != tid] + [entry]
    order = list(TARGETS)
    index.sort(key=lambda e: order.index(e["id"]) if e["id"] in order else 99)
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
