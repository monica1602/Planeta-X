# SPHEREx Motion Explorer (Planeta-X)

Observatório virtual + máquina do tempo astronômica + detector de movimento, feito para o desafio
[Planeta X e SPHEREx — NASA Space Apps 2026](https://www.spaceappschallenge.org/2026/challenges/planet-x-and-spherex/?tab=resources).

Usa **imagens reais** da SPHEREx (Data Release 1, NASA/IPAC IRSA) para:

1. **Selecionar coordenadas** — AR/Dec, nome (Sesame/CDS) ou alvos do desafio; mapa Aladin Lite com HiPS SPHEREx.
2. **Consultar observações** — imagens por data, detector (D1–D6) e comprimento de onda, com links para os FITS originais.
3. **Comparar no tempo** — pilhas por época lado a lado, animação (pisca-pisca), subtração B − A, só com λ equivalentes.
4. **Detectar candidatos** — fontes > Nσ, associação entre épocas, correção de registro, significância do deslocamento,
   índice de confiabilidade (saturação, borda, artefatos, fantasmas, consistência entre bandas) e comparação com Gaia DR3/CatWISE2020.
   Inclui fotometria por quadro e teste de variabilidade em λ equivalente.
5. **Resultados** — marcações, relatório HTML, CSV, JSON, GIF/WebM/PNG e link compartilhável.

> “Planeta X” é o nome do desafio. A ferramenta aponta **candidatos**; nada é declarado descoberta sem validação independente.

## Executar

O site é estático (HTML + ES modules, sem build):

```bash
python3 -m http.server 8000   # abra http://localhost:8000
```

Testes (Node ≥ 18):

```bash
npm test
```

## Dados

`data/<alvo>/` contém recortes já alinhados (grade TAN 51×51, 6,15″/px, norte para cima) gerados por
`pipeline/build_targets.py`, que:

- consulta o SIA da IRSA (`spherex_dr1`) e lê os FITS do bucket público `s3://nasa-irsa-spherex/`;
- reprojeta cada imagem com a WCS da própria imagem e converte bandeiras de qualidade em máscara;
- busca referências Gaia DR3 / CatWISE2020 via IRSA TAP.

Alvos incluídos: Estrela de Barnard, Epsilon Indi B, WISE 0855−0714, RW Aurigae e R Draconis. Para outra região:

```bash
pip install -r pipeline/requirements.txt
python pipeline/build_targets.py --custom minha-regiao 269.45 4.74 "Minha região"
```

Formato: `D<n>.f32` (Float32, quadros concatenados, MJy/sr), `D<n>.mask` (Uint8: 1 = sem dado, 2 = artefato) e `meta.json`.

## Limitações

Cerca de duas épocas por região (~6 meses); movimentos < ~0,3 px (≈2″) são difíceis de medir; estrelas brilhantes saturam;
paralaxe, fantasmas ópticos e fontes misturadas podem imitar movimento. O índice de confiabilidade é heurístico, não uma probabilidade.
